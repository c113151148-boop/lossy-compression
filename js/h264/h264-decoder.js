/**
 * @file h264-decoder.js - H.264 解壓縮的主流程：一包資料變回一幀畫面
 *
 * 每個巨集區塊依序：讀出內容 -> 做出和編碼器相同的預測 -> 反量化 -> 反 DCT -> 相加。
 * 只支援這個網站會用到的功能（Baseline、CAVLC、16x16 動態補償、只參考前一幀），
 * 遇到其他功能時會說明原因，不會輸出錯誤的畫面。
 */

/* ---------- 主流程 ---------- */

/**
 * 建立解碼器。
 * @param {Uint8Array} spsNal - 影片開頭的 SPS
 * @param {Uint8Array} ppsNal - 影片開頭的 PPS
 * @returns {Object} 解碼器，記錄設定與前一幀
 */
function h264CreateDecoder(spsNal, ppsNal) {
  return {
    sps: h264ReadSps(spsNal),
    pps: h264ReadPps(ppsNal),
    reference: null,
    macroblock: h264CreateMacroblock()
  };
}

/**
 * 解開一幀。
 * @param {Object} decoder - 解碼器，由 h264CreateDecoder 建立
 * @param {Uint8Array} nal - 一個 NAL 單元（H.264 的一包資料）
 * @returns {Object} 還原後的畫面，格式見 h264CreatePicture
 */
function h264DecodeFrame(decoder, nal) {
  const sps = decoder.sps;
  const reader = createBitReader(h264UnwrapNal(nal));
  const header = h264ReadSliceHeader(reader, nal[0] & 31, sps, decoder.pps);
  if (!header.isKeyFrame && decoder.reference === null) {
    throw new Error("影片缺少開頭的 I 幀，無法解碼。");
  }

  const picture = h264CreatePicture(sps.mbColumns, sps.mbRows, header.qp);
  const mb = decoder.macroblock;
  const mbCount = sps.mbColumns * sps.mbRows;
  let skipRun = 0;
  let hasReadRun = false;

  for (let index = 0; index < mbCount; index += 1) {
    const mbX = index % sps.mbColumns;
    const mbY = Math.floor(index / sps.mbColumns);
    h264ClearLevels(mb);
    mb.motionX = 0;
    mb.motionY = 0;

    if (!header.isKeyFrame && !hasReadRun) {
      skipRun = h264ReadUnsigned(reader); // 接下來連續幾個 SKIP
      hasReadRun = true;
    }
    if (!header.isKeyFrame && skipRun > 0) {
      skipRun -= 1;
      mb.type = H264_MB_SKIP;
      const motion = h264SkipMotion(picture, mbX, mbY);
      mb.motionX = motion.x;
      mb.motionY = motion.y;
    } else {
      hasReadRun = false;
      h264ReadMacroblock(reader, picture, mb, mbX, mbY, header.isKeyFrame);
    }

    if (h264IsIntra(mb.type)) {
      h264DecodeIntra(picture, mb, mbX, mbY);
    } else {
      h264DecodeInter(picture, decoder.reference, mb, mbX, mbY);
    }
    h264StoreMacroblockInfo(picture, mb, mbX, mbY);
  }
  if (bitReaderIsPastEnd(reader)) {
    throw new Error("影片資料不完整。");
  }

  h264DeblockPicture(picture);
  decoder.reference = picture;
  return picture;
}

/**
 * 做出幀內預測，再加上殘差。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264DecodeIntra(picture, mb, mbX, mbY) {
  if (mb.type === H264_MB_INTRA4) {
    for (let block = 0; block < 16; block += 1) {
      const neighbors = h264LoadNeighbors(picture, mbX, mbY, block);
      h264PredictIntra4(neighbors, mb.intra4Modes[block], h264Intra4Prediction);
      h264ReconstructIntra4Block(picture, mb, mbX, mbY, block, h264Intra4Prediction);
    }
  } else {
    h264PredictIntra16(picture.y, picture.width, mbX, mbY, mb.intra16Mode, h264LumaPrediction);
    h264ReconstructLuma(picture, mb, mbX, mbY, h264LumaPrediction);
  }
  const stride = picture.width / 2;
  h264PredictIntraChroma(picture.u, stride, mbX, mbY, mb.chromaMode, h264ChromaPredictions[0]);
  h264PredictIntraChroma(picture.v, stride, mbX, mbY, mb.chromaMode, h264ChromaPredictions[1]);
  h264ReconstructChroma(picture, mb, mbX, mbY, 0, h264ChromaPredictions[0]);
  h264ReconstructChroma(picture, mb, mbX, mbY, 1, h264ChromaPredictions[1]);
}

/**
 * 用移動向量從前一幀取出預測，再加上殘差。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} reference - 參考畫面，也就是前一幀還原後的樣子
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264DecodeInter(picture, reference, mb, mbX, mbY) {
  const x = mbX * 64 + mb.motionX;
  const y = mbY * 64 + mb.motionY;
  const chromaWidth = reference.width / 2;
  const chromaHeight = reference.height / 2;
  h264PredictLuma(reference, x, y, h264LumaPrediction);
  h264PredictChroma(reference.u, chromaWidth, chromaHeight, x, y, h264ChromaPredictions[0]);
  h264PredictChroma(reference.v, chromaWidth, chromaHeight, x, y, h264ChromaPredictions[1]);
  h264FinishInter(picture, mb, mbX, mbY);
}

/* ---------- 讀出一個巨集區塊 ---------- */

/**
 * 讀出一個巨集區塊，填進 mb。順序和 h264WriteMacroblock 完全相同。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {boolean} isKeyFrame - 是不是 I 幀
 */
function h264ReadMacroblock(reader, picture, mb, mbX, mbY, isKeyFrame) {
  let code = h264ReadUnsigned(reader);
  if (!isKeyFrame) {
    if (code === 0) {
      mb.type = H264_MB_INTER;
      const guess = h264GuessMotion(picture, mbX, mbY);
      mb.motionX = guess.x + h264ReadSigned(reader);
      mb.motionY = guess.y + h264ReadSigned(reader);
      mb.codedBlockPattern = H264_CBP_INTER[h264ReadUnsigned(reader)];
      h264ReadResidual(reader, picture, mb, mbX, mbY);
      return;
    }
    if (code < 5) {
      throw new Error("這支影片使用較小的動態補償區塊，本網站只能解開由本網站壓縮的影片。");
    }
    code -= 5;
  }

  if (code === 0) {
    mb.type = H264_MB_INTRA4;
    h264ReadIntra4Modes(reader, picture, mb, mbX, mbY);
    mb.chromaMode = h264ReadUnsigned(reader);
    mb.codedBlockPattern = H264_CBP_INTRA[h264ReadUnsigned(reader)];
  } else if (code <= 24) {
    mb.type = H264_MB_INTRA16;
    const combined = code - 1;
    mb.intra16Mode = combined % 4;
    mb.codedBlockPattern = (Math.floor(combined / 4) % 3) * 16;
    if (combined >= 12) {
      mb.codedBlockPattern += 15;
    }
    mb.chromaMode = h264ReadUnsigned(reader);
  } else {
    throw new Error("H.264 資料損壞或使用未支援的區塊類型。");
  }
  h264ReadResidual(reader, picture, mb, mbX, mbY);
}

/**
 * 讀出 16 個小塊的預測模式：1 代表猜中了，否則接著讀 3 個位元。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264ReadIntra4Modes(reader, picture, mb, mbX, mbY) {
  const stride = picture.mbColumns * 4;
  for (let block = 0; block < 16; block += 1) {
    const guess = h264GuessIntra4Mode(picture, mbX, mbY, block);
    let mode = guess;
    if (bitReaderGet(reader, 1) === 0) {
      mode = bitReaderGet(reader, 3);
      if (mode >= guess) {
        mode += 1;
      }
    }
    mb.intra4Modes[block] = mode;
    const x = mbX * 4 + H264_BLOCK_X[block];
    const y = mbY * 4 + H264_BLOCK_Y[block];
    picture.intra4Modes[y * stride + x] = mode;
  }
}

/**
 * 讀出量化後的係數，存進 mb。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264ReadResidual(reader, picture, mb, mbX, mbY) {
  if (mb.codedBlockPattern === undefined) {
    throw new Error("H.264 資料損壞：殘差區域代碼不正確。");
  }
  if (mb.codedBlockPattern !== 0 || mb.type === H264_MB_INTRA16) {
    if (h264ReadSigned(reader) !== 0) {
      throw new Error("這支影片會中途改變 QP，本網站只能解開由本網站壓縮的影片。");
    }
    h264CodeResidual(picture, mb, mbX, mbY, function (levels, offset, count, context) {
      return h264ReadCoefficients(reader, levels, offset, count, context);
    });
  }
}
