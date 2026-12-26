/**
 * @file h264-encoder.js - H.264 壓縮的主流程：一幀畫面變成一包資料
 *
 * 每個 16x16 巨集區塊依序：選擇預測方式 -> 算出殘差 -> 整數 DCT -> 量化 -> 還原 -> 寫出。
 * 第一幀與之後每 2 秒放一個 I 幀（只用幀內預測，可以從這裡開始播放），
 * 其他都是 P 幀（可以參考前一幀，檔案小很多）。
 */

/* ---------- 主流程 ---------- */

/**
 * 建立編碼器。
 * @param {Object} options - { width, height, fps, qp }
 * @returns {Object} 編碼器，記錄設定、前一幀與統計數字
 */
function h264CreateEncoder(options) {
  const settings = {
    width: options.width,
    height: options.height,
    fps: options.fps,
    mbColumns: Math.ceil(options.width / 16),
    mbRows: Math.ceil(options.height / 16)
  };
  return {
    settings: settings,
    qp: options.qp,
    // 一個位元「值多少失真」。QP 越大越想省位元
    lambda: Math.max(1, Math.round(Math.pow(2, (options.qp - 12) / 6))),
    keyFrameInterval: options.fps * 2, // 每 2 秒一個 I 幀，方便跳轉
    frameIndex: 0,
    frameNumber: 0,
    keyFrameId: 0,
    reference: null,                   // 前一幀還原後的畫面
    source: h264CreatePicture(settings.mbColumns, settings.mbRows, options.qp),
    macroblock: h264CreateMacroblock(),
    sps: h264WriteSps(settings),
    pps: h264WritePps(),
    stats: {
      frameCount: 0, keyFrameCount: 0,
      intraCount: 0, interCount: 0, skipCount: 0,
      coefficientCount: 0, nonZeroCount: 0
    }
  };
}

/**
 * 壓縮一幀。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Uint8ClampedArray} rgba - 這一幀的 RGBA 像素
 * @returns {Object} { nal: 壓縮資料, isKeyFrame, picture: 還原後的畫面 }
 */
function h264EncodeFrame(encoder, rgba) {
  const settings = encoder.settings;
  h264RgbaToPicture(rgba, settings.width, settings.height, encoder.source);

  const isKeyFrame = encoder.frameIndex % encoder.keyFrameInterval === 0;
  if (isKeyFrame) {
    encoder.frameNumber = 0;
    encoder.keyFrameId += 1;
  }
  const picture = h264CreatePicture(settings.mbColumns, settings.mbRows, encoder.qp);
  const writer = createBitWriter();
  h264WriteSliceHeader(writer, {
    isKeyFrame: isKeyFrame,
    frameNumber: encoder.frameNumber,
    keyFrameId: encoder.keyFrameId,
    qp: encoder.qp
  });

  let skipRun = 0; // 目前連續幾個 SKIP
  for (let mbY = 0; mbY < settings.mbRows; mbY += 1) {
    for (let mbX = 0; mbX < settings.mbColumns; mbX += 1) {
      const mb = encoder.macroblock;
      h264ClearLevels(mb);
      if (isKeyFrame) {
        h264EncodeIntra(encoder, picture, mb, mbX, mbY, Infinity);
      } else {
        h264EncodeInterFrameMacroblock(encoder, picture, mb, mbX, mbY);
      }

      if (mb.type === H264_MB_SKIP) {
        skipRun += 1;
        encoder.stats.skipCount += 1;
      } else {
        if (!isKeyFrame) {
          h264WriteUnsigned(writer, skipRun);
          skipRun = 0;
        }
        h264WriteMacroblock(writer, picture, mb, mbX, mbY, isKeyFrame);
      }
      h264CountLevels(encoder.stats, mb);
      h264StoreMacroblockInfo(picture, mb, mbX, mbY);
    }
  }
  if (skipRun > 0) {
    h264WriteUnsigned(writer, skipRun);
  }

  h264DeblockPicture(picture);

  let nalType = H264_NAL_P_FRAME;
  if (isKeyFrame) {
    nalType = H264_NAL_I_FRAME;
    encoder.stats.keyFrameCount += 1;
  }
  encoder.reference = picture;
  encoder.frameIndex += 1;
  encoder.frameNumber += 1;
  encoder.stats.frameCount += 1;
  return {
    nal: h264FinishNal(writer, nalType),
    isKeyFrame: isKeyFrame,
    picture: picture
  };
}

/**
 * 統計量化後有多少係數變成 0，給畫面顯示。
 * @param {Object} stats - 統計數字，直接累加
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 */
function h264CountLevels(stats, mb) {
  stats.coefficientCount += 384; // 256 個亮度 + 128 個色度
  if (mb.type === H264_MB_INTER) {
    stats.interCount += 1;
  }
  if (mb.type === H264_MB_SKIP) {
    return;
  }
  const groups = [mb.lumaLevels, mb.lumaDcLevels, mb.chromaDcLevels, mb.chromaAcLevels];
  for (let g = 0; g < groups.length; g += 1) {
    const levels = groups[g];
    for (let i = 0; i < levels.length; i += 1) {
      if (levels[i] !== 0) {
        stats.nonZeroCount += 1;
      }
    }
  }
}

/* ---------- P 幀：選擇預測方式 ---------- */

/**
 * 處理 P 幀的一個巨集區塊：
 * 依序嘗試 SKIP、動態補償、幀內預測，決定後把結果填進 mb。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264EncodeInterFrameMacroblock(encoder, picture, mb, mbX, mbY) {
  const source = encoder.source;
  const reference = encoder.reference;

  // 先試最省的 SKIP：照抄後如果殘差量化完全是 0，就不用再找了
  const skipMotion = h264SkipMotion(picture, mbX, mbY);
  h264PredictLuma(reference, mbX * 64 + skipMotion.x, mbY * 64 + skipMotion.y, h264LumaPrediction);
  const skipSad = h264SadBlock(source.y, source.width, mbX * 16, mbY * 16, 16, h264LumaPrediction);
  if (skipSad < 256 * 2 + encoder.lambda * 64) {
    h264QuantizeInter(encoder, picture, mb, mbX, mbY, skipMotion);
    if (mb.codedBlockPattern === 0) {
      mb.type = H264_MB_SKIP;
      h264FinishInter(picture, mb, mbX, mbY);
      return;
    }
    h264ClearLevels(mb);
  }

  // 尋找最好的移動向量
  const guess = h264GuessMotion(picture, mbX, mbY);
  const motion = h264SearchMotion(source, reference, mbX, mbY, guess, encoder.lambda);

  // 如果幀內預測猜得更準（例如新出現的物體），就改用幀內預測
  if (motion.cost > 256 * 3) {
    if (h264EncodeIntra(encoder, picture, mb, mbX, mbY, motion.cost)) {
      return;
    }
    h264ClearLevels(mb);
  }

  h264PredictLuma(reference, mbX * 64 + motion.x, mbY * 64 + motion.y, h264LumaPrediction);
  h264QuantizeInter(encoder, picture, mb, mbX, mbY, motion);
  if (mb.codedBlockPattern === 0 && motion.x === skipMotion.x && motion.y === skipMotion.y) {
    mb.type = H264_MB_SKIP;
  }
  h264FinishInter(picture, mb, mbX, mbY);
}

/**
 * 亮度預測已經放在 h264LumaPrediction，這裡補上色度預測並量化殘差。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {Object} motion - 移動向量 { x, y }
 */
function h264QuantizeInter(encoder, picture, mb, mbX, mbY, motion) {
  const source = encoder.source;
  const reference = encoder.reference;
  const chromaWidth = reference.width / 2;
  const chromaHeight = reference.height / 2;
  mb.type = H264_MB_INTER;
  mb.motionX = motion.x;
  mb.motionY = motion.y;
  h264PredictChroma(reference.u, chromaWidth, chromaHeight,
    mbX * 64 + motion.x, mbY * 64 + motion.y, h264ChromaPredictions[0]);
  h264PredictChroma(reference.v, chromaWidth, chromaHeight,
    mbX * 64 + motion.x, mbY * 64 + motion.y, h264ChromaPredictions[1]);
  h264QuantizeLuma(source, mb, mbX, mbY, picture.qp);
  h264QuantizeChroma(source, mb, mbX, mbY, picture.qp);
}

/* ---------- 幀內預測：挑選模式 ---------- */

/** 挑選模式時的暫存區：正在嘗試的預測，以及 4x4 小塊目前最好的預測。 */
const h264IntraCandidate = new Int32Array(256);
const h264Intra4Best = new Int32Array(16);

/**
 * 用幀內預測編碼一個巨集區塊。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} costLimit - 代價不比這個值低就放棄；Infinity 代表一定要用幀內預測
 * @returns {boolean} 採用幀內預測時為 true
 */
function h264EncodeIntra(encoder, picture, mb, mbX, mbY, costLimit) {
  const source = encoder.source;
  mb.motionX = 0;
  mb.motionY = 0;

  // 先試 16x16 的 4 種模式
  let bestMode = 2;
  let bestCost = Infinity;
  for (let mode = 0; mode < 4; mode += 1) {
    if (h264CanUseIntra16Mode(mode, mbX, mbY)) {
      h264PredictIntra16(picture.y, picture.width, mbX, mbY, mode, h264IntraCandidate);
      const cost = h264SadBlock(source.y, source.width, mbX * 16, mbY * 16, 16, h264IntraCandidate);
      if (cost < bestCost) {
        bestCost = cost;
        bestMode = mode;
      }
    }
  }

  if (costLimit !== Infinity) {
    bestCost += encoder.lambda * 12; // P 幀裡改用幀內預測，通常要多花位元存殘差
  }

  // 平坦的區域 16x16 就夠了；細節多的地方再試 4x4
  const intra4Overhead = encoder.lambda * 24; // 4x4 要多存 16 個模式
  let intra4Cost = Infinity;
  if (bestCost > 256 + intra4Overhead) {
    intra4Cost = h264EncodeIntra4(encoder, picture, mb, mbX, mbY) + intra4Overhead;
    if (costLimit !== Infinity) {
      intra4Cost += encoder.lambda * 12;
    }
  }
  if (Math.min(bestCost, intra4Cost) >= costLimit) {
    return false;
  }

  if (intra4Cost < bestCost) {
    mb.type = H264_MB_INTRA4;
  } else {
    h264ClearLevels(mb);
    mb.type = H264_MB_INTRA16;
    mb.intra16Mode = bestMode;
    h264PredictIntra16(picture.y, picture.width, mbX, mbY, bestMode, h264LumaPrediction);
    h264QuantizeLuma(source, mb, mbX, mbY, picture.qp);
    h264ReconstructLuma(picture, mb, mbX, mbY, h264LumaPrediction);
  }
  h264EncodeIntraChroma(encoder, picture, mb, mbX, mbY);
  encoder.stats.intraCount += 1;
  return true;
}

/**
 * 4x4 模式：每個小塊從 9 種方向中挑最像的，還原後才輪到下一塊。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @returns {number} 16 個小塊的總代價
 */
function h264EncodeIntra4(encoder, picture, mb, mbX, mbY) {
  const source = encoder.source;
  let totalCost = 0;
  mb.type = H264_MB_INTRA4;
  mb.codedBlockPattern = 0;
  for (let block = 0; block < 16; block += 1) {
    const left = mbX * 16 + H264_BLOCK_X[block] * 4;
    const top = mbY * 16 + H264_BLOCK_Y[block] * 4;
    const neighbors = h264LoadNeighbors(picture, mbX, mbY, block);
    const guess = h264GuessIntra4Mode(picture, mbX, mbY, block);

    let bestMode = 2;
    let bestCost = Infinity;
    for (let mode = 0; mode < 9; mode += 1) {
      if (h264CanUseIntra4Mode(mode, neighbors)) {
        h264PredictIntra4(neighbors, mode, h264Intra4Prediction);
        let cost = h264SadBlock(source.y, source.width, left, top, 4, h264Intra4Prediction);
        if (mode !== guess) {
          cost += encoder.lambda * 3; // 沒猜中模式要多花 3 個位元
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestMode = mode;
          h264Intra4Best.set(h264Intra4Prediction);
        }
      }
    }
    totalCost += bestCost;
    mb.intra4Modes[block] = bestMode;

    // 立刻記下模式，下一個小塊要用來猜
    const stride = picture.mbColumns * 4;
    picture.intra4Modes[(top / 4) * stride + left / 4] = bestMode;

    h264LoadResidual(source.y, source.width, left, top, h264Intra4Best, 0, 4);
    h264ForwardTransform(h264EncodeBlock);
    const count = h264QuantizeBlock(h264EncodeBlock, picture.qp, true, 0, mb.lumaLevels, block * 16);
    if (count > 0) {
      mb.codedBlockPattern = mb.codedBlockPattern | (1 << (block >> 2));
    }
    h264ReconstructIntra4Block(picture, mb, mbX, mbY, block, h264Intra4Best);
  }
  return totalCost;
}

/**
 * 從 4 種模式中挑出色度最像的，U 與 V 必須使用同一種。
 * @param {Object} encoder - 編碼器，由 h264CreateEncoder 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264EncodeIntraChroma(encoder, picture, mb, mbX, mbY) {
  const source = encoder.source;
  const stride = picture.width / 2;
  let bestMode = 0;
  let bestCost = Infinity;
  for (let mode = 0; mode < 4; mode += 1) {
    if (h264CanUseChromaMode(mode, mbX, mbY)) {
      h264PredictIntraChroma(picture.u, stride, mbX, mbY, mode, h264IntraCandidate);
      let cost = h264SadBlock(source.u, stride, mbX * 8, mbY * 8, 8, h264IntraCandidate);
      h264PredictIntraChroma(picture.v, stride, mbX, mbY, mode, h264IntraCandidate);
      cost += h264SadBlock(source.v, stride, mbX * 8, mbY * 8, 8, h264IntraCandidate);
      if (cost < bestCost) {
        bestCost = cost;
        bestMode = mode;
      }
    }
  }
  mb.chromaMode = bestMode;
  h264PredictIntraChroma(picture.u, stride, mbX, mbY, bestMode, h264ChromaPredictions[0]);
  h264PredictIntraChroma(picture.v, stride, mbX, mbY, bestMode, h264ChromaPredictions[1]);
  h264QuantizeChroma(source, mb, mbX, mbY, picture.qp);
  h264ReconstructChroma(picture, mb, mbX, mbY, 0, h264ChromaPredictions[0]);
  h264ReconstructChroma(picture, mb, mbX, mbY, 1, h264ChromaPredictions[1]);
}

/* ---------- 殘差的轉換與量化 ---------- */

/** 轉換時的暫存區：正在處理的 4x4 小塊，以及各小塊的 DC。 */
const h264EncodeBlock = new Int32Array(16);
const h264EncodeDc = new Int32Array(16);

/**
 * 算出殘差（原始減預測），取 4x4 放進 h264EncodeBlock。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 * @param {Int32Array} prediction - 預測的像素
 * @param {number} predictionAt - 這個小塊從 prediction 的第幾格開始
 * @param {number} predictionStride - prediction 一列有幾個像素
 */
function h264LoadResidual(plane, stride, left, top, prediction, predictionAt, predictionStride) {
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      h264EncodeBlock[y * 4 + x] = plane[(top + y) * stride + left + x] -
                                   prediction[predictionAt + y * predictionStride + x];
    }
  }
}

/**
 * 轉換並量化整塊 16x16 亮度的殘差（INTRA16 與 INTER）。
 * @param {Object} source - 原始畫面
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 */
function h264QuantizeLuma(source, mb, mbX, mbY, qp) {
  const isIntra16 = mb.type === H264_MB_INTRA16;
  let firstIndex = 0;
  if (isIntra16) {
    firstIndex = 1;
  }
  let pattern = 0;
  for (let block = 0; block < 16; block += 1) {
    const blockX = H264_BLOCK_X[block];
    const blockY = H264_BLOCK_Y[block];
    h264LoadResidual(source.y, source.width, mbX * 16 + blockX * 4, mbY * 16 + blockY * 4,
      h264LumaPrediction, blockY * 64 + blockX * 4, 16);
    h264ForwardTransform(h264EncodeBlock);
    if (isIntra16) {
      h264EncodeDc[blockY * 4 + blockX] = h264EncodeBlock[0];
    }
    const count = h264QuantizeBlock(h264EncodeBlock, qp, isIntra16, firstIndex,
      mb.lumaLevels, block * 16);
    if (count > 0) {
      pattern = pattern | (1 << (block >> 2));
    }
  }
  if (isIntra16) {
    h264QuantizeLumaDc(h264EncodeDc, qp, mb.lumaDcLevels);
    if (pattern !== 0) {
      pattern = 15; // INTRA16 只能全部存或全部不存
    }
  }
  mb.codedBlockPattern = pattern;
}

/**
 * 轉換並量化兩塊 8x8 色度的殘差，並把結果記進 codedBlockPattern。
 * @param {Object} source - 原始畫面
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} lumaQp - 亮度的 QP，色度會換算成自己的 QP
 */
function h264QuantizeChroma(source, mb, mbX, mbY, lumaQp) {
  const qp = H264_CHROMA_QP[lumaQp];
  const stride = source.width / 2;
  const isIntra = h264IsIntra(mb.type);
  const planes = [source.u, source.v];
  const shift = 16 + Math.floor(qp / 6);
  let dcRounding = Math.floor((1 << shift) / 6);
  if (isIntra) {
    dcRounding = Math.floor((1 << shift) / 3);
  }

  let dcCount = 0;
  let acCount = 0;
  for (let part = 0; part < 2; part += 1) {
    for (let block = 0; block < 4; block += 1) {
      const blockX = block % 2;
      const blockY = Math.floor(block / 2);
      h264LoadResidual(planes[part], stride, mbX * 8 + blockX * 4, mbY * 8 + blockY * 4,
        h264ChromaPredictions[part], blockY * 32 + blockX * 4, 8);
      h264ForwardTransform(h264EncodeBlock);
      h264EncodeDc[block] = h264EncodeBlock[0];
      acCount += h264QuantizeBlock(h264EncodeBlock, qp, isIntra, 1,
        mb.chromaAcLevels, (part * 4 + block) * 16);
    }
    h264Hadamard2x2(h264EncodeDc, 0);
    for (let block = 0; block < 4; block += 1) {
      const level = h264QuantizeValue(h264EncodeDc[block], H264_QUANT_SCALE[qp % 6][0],
        dcRounding, shift);
      mb.chromaDcLevels[part * 4 + block] = level;
      if (level !== 0) {
        dcCount += 1;
      }
    }
  }
  if (acCount > 0) {
    mb.codedBlockPattern = mb.codedBlockPattern | 32;
  } else if (dcCount > 0) {
    mb.codedBlockPattern = mb.codedBlockPattern | 16;
  }
}

/* ---------- 寫出一個巨集區塊 ---------- */

/**
 * 把 mb 裡的內容依標準的順序寫出去。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {boolean} isKeyFrame - 是不是 I 幀
 */
function h264WriteMacroblock(writer, picture, mb, mbX, mbY, isKeyFrame) {
  // P 幀裡，0 到 4 留給動態補償，幀內預測的編號要往後移 5
  let intraOffset = 5;
  if (isKeyFrame) {
    intraOffset = 0;
  }
  const lumaPattern = mb.codedBlockPattern & 15;
  const chromaPattern = mb.codedBlockPattern >> 4;

  if (mb.type === H264_MB_INTER) {
    h264WriteUnsigned(writer, 0);
    const guess = h264GuessMotion(picture, mbX, mbY);
    h264WriteSigned(writer, mb.motionX - guess.x); // 只存和猜測的差
    h264WriteSigned(writer, mb.motionY - guess.y);
    h264WriteUnsigned(writer, H264_CBP_INTER.indexOf(mb.codedBlockPattern));
  } else if (mb.type === H264_MB_INTRA4) {
    h264WriteUnsigned(writer, intraOffset);
    h264WriteIntra4Modes(writer, picture, mb, mbX, mbY);
    h264WriteUnsigned(writer, mb.chromaMode);
    h264WriteUnsigned(writer, H264_CBP_INTRA.indexOf(mb.codedBlockPattern));
  } else {
    // INTRA16 把模式與 codedBlockPattern 合併成一個編號
    let code = 1 + mb.intra16Mode + chromaPattern * 4;
    if (lumaPattern !== 0) {
      code += 12;
    }
    h264WriteUnsigned(writer, intraOffset + code);
    h264WriteUnsigned(writer, mb.chromaMode);
  }

  if (mb.codedBlockPattern !== 0 || mb.type === H264_MB_INTRA16) {
    h264WriteSigned(writer, 0); // QP 和前一塊相同
    h264CodeResidual(picture, mb, mbX, mbY, function (levels, offset, count, context) {
      return h264WriteCoefficients(writer, levels, offset, count, context);
    });
  }
}

/**
 * 寫出 16 個小塊的預測模式。先猜一個，猜中只要 1 個位元。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264WriteIntra4Modes(writer, picture, mb, mbX, mbY) {
  for (let block = 0; block < 16; block += 1) {
    const guess = h264GuessIntra4Mode(picture, mbX, mbY, block);
    const mode = mb.intra4Modes[block];
    if (mode === guess) {
      bitWriterPut(writer, 1, 1); // 猜中了
    } else {
      bitWriterPut(writer, 0, 1);
      if (mode < guess) {
        bitWriterPut(writer, mode, 3);
      } else {
        bitWriterPut(writer, mode - 1, 3); // 跳過已知不是答案的 guess
      }
    }
  }
}
