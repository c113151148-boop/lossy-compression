/**
 * @file h264-headers.js - H.264 的資料包裝與檔頭
 *
 * 影片開頭有兩份設定：SPS 記錄畫面大小與幀率，PPS 記錄編碼方式。
 * 每一幀的開頭還有 Slice header，記錄這一幀是 I 幀或 P 幀、使用的 QP。
 * 每一份資料都要包成 NAL 單元，播放器才認得出開頭與種類。
 * 寫入與讀取的函式放在一起，兩邊的順序必須完全相同。
 */

/* ---------- NAL 包裝 ---------- */

/** NAL 的種類 */
const H264_NAL_P_FRAME = 1;
const H264_NAL_I_FRAME = 5;
const H264_NAL_SPS = 7;
const H264_NAL_PPS = 8;

/**
 * 結束一份資料並包成 NAL。
 * 資料中連續兩個 0 後面若接 0 到 3，要插入一個 3，避免被誤認成 NAL 的開頭標記。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} nalType - NAL 的種類
 * @returns {Uint8Array} 包好的 NAL
 */
function h264FinishNal(writer, nalType) {
  bitWriterPut(writer, 1, 1); // 結尾記號 1，後面補 0
  bitWriterAlign(writer, 0);
  const payload = bitWriterFinish(writer);

  const output = createBitWriter();
  bitWriterPushByte(output, (3 << 5) | nalType);
  let zeroCount = 0;
  for (let i = 0; i < payload.length; i += 1) {
    if (zeroCount === 2 && payload[i] <= 3) {
      bitWriterPushByte(output, 3);
      zeroCount = 0;
    }
    bitWriterPushByte(output, payload[i]);
    if (payload[i] === 0) {
      zeroCount += 1;
    } else {
      zeroCount = 0;
    }
  }
  return bitWriterFinish(output);
}

/**
 * 拿掉插入的 3，並去掉第一個 byte（NAL 種類）。
 * @param {Uint8Array} nal - 一個 NAL 單元（H.264 的一包資料）
 * @returns {Uint8Array} 原本的資料
 */
function h264UnwrapNal(nal) {
  const result = new Uint8Array(nal.length);
  let length = 0;
  let zeroCount = 0;
  for (let i = 1; i < nal.length; i += 1) {
    if (zeroCount === 2 && nal[i] === 3) {
      zeroCount = 0;
    } else {
      result[length] = nal[i];
      length += 1;
      if (nal[i] === 0) {
        zeroCount += 1;
      } else {
        zeroCount = 0;
      }
    }
  }
  return result.slice(0, length);
}

/* ---------- 寫出設定 ---------- */

/** PPS 裡記錄的起始 QP，每幀再存差值。 */
const H264_BASE_QP = 26;

/**
 * 依畫面大小與每秒幀數，選出標準規定的等級（Level）。
 * @param {number} mbCount - 一幀有幾個巨集區塊
 * @param {number} fps - 每秒幀數
 * @returns {number} 等級代碼，例如 30 代表 Level 3.0
 */
function h264ChooseLevel(mbCount, fps) {
  // 每一列：等級代碼、每秒最多幾個巨集區塊、每幀最多幾個
  const levels = [
    [30, 40500, 1620], [31, 108000, 3600], [32, 216000, 5120],
    [40, 245760, 8192], [42, 522240, 8704], [51, 983040, 36864]
  ];
  for (let i = 0; i < levels.length; i += 1) {
    if (mbCount * fps <= levels[i][1] && mbCount <= levels[i][2]) {
      return levels[i][0];
    }
  }
  return 52;
}

/**
 * 寫出 SPS：整部影片的設定。
 * @param {Object} settings - { width, height, fps, mbColumns, mbRows }
 * @returns {Uint8Array} 包好的 NAL
 */
function h264WriteSps(settings) {
  const writer = createBitWriter();
  const mbCount = settings.mbColumns * settings.mbRows;
  bitWriterPut(writer, 66, 8);   // Baseline profile
  bitWriterPut(writer, 0xc0, 8); // 同時符合 Constrained Baseline
  bitWriterPut(writer, h264ChooseLevel(mbCount, settings.fps), 8);
  h264WriteUnsigned(writer, 0);  // SPS 編號
  h264WriteUnsigned(writer, 4);  // 幀編號用 8 個位元存
  h264WriteUnsigned(writer, 2);  // 顯示順序等於解碼順序（沒有 B 幀）
  h264WriteUnsigned(writer, 1);  // 只參考 1 張畫面
  bitWriterPut(writer, 0, 1);
  h264WriteUnsigned(writer, settings.mbColumns - 1);
  h264WriteUnsigned(writer, settings.mbRows - 1);
  bitWriterPut(writer, 1, 1);    // 逐行掃描，不是交錯
  bitWriterPut(writer, 1, 1);

  // 實際大小不是 16 的倍數時，記錄右邊和下面要裁掉多少（單位 2 像素）
  const cropRight = (settings.mbColumns * 16 - settings.width) / 2;
  const cropBottom = (settings.mbRows * 16 - settings.height) / 2;
  if (cropRight > 0 || cropBottom > 0) {
    bitWriterPut(writer, 1, 1);
    h264WriteUnsigned(writer, 0);
    h264WriteUnsigned(writer, cropRight);
    h264WriteUnsigned(writer, 0);
    h264WriteUnsigned(writer, cropBottom);
  } else {
    bitWriterPut(writer, 0, 1);
  }

  // VUI：播放器需要的額外資訊
  bitWriterPut(writer, 1, 1);
  bitWriterPut(writer, 0, 1);    // 不寫像素長寬比
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 1, 1);    // 有顏色資訊
  bitWriterPut(writer, 5, 3);
  bitWriterPut(writer, 0, 1);    // limited range
  bitWriterPut(writer, 1, 1);
  bitWriterPut(writer, 1, 8);    // 色域 BT.709
  bitWriterPut(writer, 1, 8);    // 轉換曲線 BT.709
  bitWriterPut(writer, 6, 8);    // RGB 與 YUV 的換算使用 BT.601
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 1, 1);    // 有時間資訊
  bitWriterPut(writer, 1, 32);
  bitWriterPut(writer, settings.fps * 2, 32);
  bitWriterPut(writer, 1, 1);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 1, 1);    // 告訴播放器不需要重新排序
  bitWriterPut(writer, 1, 1);
  h264WriteUnsigned(writer, 0);
  h264WriteUnsigned(writer, 0);
  h264WriteUnsigned(writer, 10);
  h264WriteUnsigned(writer, 10);
  h264WriteUnsigned(writer, 0);
  h264WriteUnsigned(writer, 1);
  return h264FinishNal(writer, H264_NAL_SPS);
}

/**
 * 寫出 PPS：編碼方式的設定。沒有註解的欄位都是「不使用這個功能」。
 * @returns {Uint8Array} 包好的 NAL
 */
function h264WritePps() {
  const writer = createBitWriter();
  h264WriteUnsigned(writer, 0); // PPS 編號
  h264WriteUnsigned(writer, 0); // 使用的 SPS 編號
  bitWriterPut(writer, 0, 1);   // 0 代表 CAVLC，1 代表 CABAC
  bitWriterPut(writer, 0, 1);
  h264WriteUnsigned(writer, 0);
  h264WriteUnsigned(writer, 0);
  h264WriteUnsigned(writer, 0);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 0, 2);
  h264WriteSigned(writer, H264_BASE_QP - 26);
  h264WriteSigned(writer, 0);
  h264WriteSigned(writer, 0);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 0, 1);
  bitWriterPut(writer, 0, 1);
  return h264FinishNal(writer, H264_NAL_PPS);
}

/**
 * 寫出一幀的開頭。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {Object} frame - { isKeyFrame, frameNumber, keyFrameId, qp }
 */
function h264WriteSliceHeader(writer, frame) {
  h264WriteUnsigned(writer, 0); // 從第 0 個巨集區塊開始
  if (frame.isKeyFrame) {
    h264WriteUnsigned(writer, 7); // I 幀
  } else {
    h264WriteUnsigned(writer, 5); // P 幀
  }
  h264WriteUnsigned(writer, 0);
  bitWriterPut(writer, frame.frameNumber & 255, 8);
  if (frame.isKeyFrame) {
    h264WriteUnsigned(writer, frame.keyFrameId & 1);
    bitWriterPut(writer, 0, 1);
    bitWriterPut(writer, 0, 1);
  } else {
    bitWriterPut(writer, 0, 1);
    bitWriterPut(writer, 0, 1);
    bitWriterPut(writer, 0, 1);
  }
  h264WriteSigned(writer, frame.qp - H264_BASE_QP);
}

/* ---------- 讀取設定 ---------- */

/**
 * 讀出 SPS，取得影片大小。遇到不支援的功能時說明原因。
 * @param {Uint8Array} nal - 一個 NAL 單元（H.264 的一包資料）
 * @returns {Object} { frameNumberBits, mbColumns, mbRows, width, height }
 */
function h264ReadSps(nal) {
  const reader = createBitReader(h264UnwrapNal(nal));
  const profile = bitReaderGet(reader, 8);
  bitReaderSkip(reader, 16);
  if (profile !== 66) {
    throw new Error("這支影片使用 H.264 的進階功能（例如 B 幀或 CABAC），" +
      "本網站只能解開由本網站壓縮的 Baseline 影片。");
  }
  h264ReadUnsigned(reader);
  const frameNumberBits = h264ReadUnsigned(reader) + 4;
  const orderType = h264ReadUnsigned(reader);
  if (orderType !== 2) {
    throw new Error("這支影片的幀順序設定不同，本網站只能解開由本網站壓縮的影片。");
  }
  h264ReadUnsigned(reader);
  bitReaderSkip(reader, 1);
  const mbColumns = h264ReadUnsigned(reader) + 1;
  const mbRows = h264ReadUnsigned(reader) + 1;
  bitReaderSkip(reader, 2);
  let cropRight = 0;
  let cropBottom = 0;
  if (bitReaderGet(reader, 1) === 1) {
    h264ReadUnsigned(reader);
    cropRight = h264ReadUnsigned(reader) * 2;
    h264ReadUnsigned(reader);
    cropBottom = h264ReadUnsigned(reader) * 2;
  }
  return {
    frameNumberBits: frameNumberBits,
    mbColumns: mbColumns,
    mbRows: mbRows,
    width: mbColumns * 16 - cropRight,
    height: mbRows * 16 - cropBottom
  };
}

/**
 * 讀出 PPS，取得起始 QP。
 * @param {Uint8Array} nal - 一個 NAL 單元（H.264 的一包資料）
 * @returns {Object} { baseQp }
 */
function h264ReadPps(nal) {
  const reader = createBitReader(h264UnwrapNal(nal));
  h264ReadUnsigned(reader);
  h264ReadUnsigned(reader);
  const usesCabac = bitReaderGet(reader, 1) === 1;
  bitReaderSkip(reader, 1);
  const sliceGroups = h264ReadUnsigned(reader);
  const referenceCount = h264ReadUnsigned(reader);
  h264ReadUnsigned(reader);
  bitReaderSkip(reader, 3);
  const baseQp = 26 + h264ReadSigned(reader);
  h264ReadSigned(reader);
  const chromaOffset = h264ReadSigned(reader);
  const otherFlags = bitReaderGet(reader, 3);
  if (usesCabac || sliceGroups !== 0 || referenceCount !== 0 ||
      chromaOffset !== 0 || otherFlags !== 0) {
    throw new Error("這支影片的編碼設定不同，本網站只能解開由本網站壓縮的影片。");
  }
  return { baseQp: baseQp };
}

/**
 * 讀出一幀的開頭。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number} nalType - NAL 的種類
 * @param {Object} sps - h264ReadSps 的結果
 * @param {Object} pps - h264ReadPps 的結果
 * @returns {Object} { isKeyFrame, qp }
 */
function h264ReadSliceHeader(reader, nalType, sps, pps) {
  const firstMacroblock = h264ReadUnsigned(reader);
  const sliceType = h264ReadUnsigned(reader) % 5; // 0 是 P，2 是 I
  h264ReadUnsigned(reader);
  bitReaderSkip(reader, sps.frameNumberBits);
  const isKeyFrame = nalType === H264_NAL_I_FRAME;
  if (firstMacroblock !== 0 || (isKeyFrame && sliceType !== 2) || (!isKeyFrame && sliceType !== 0)) {
    throw new Error("這支影片的幀結構不同，本網站只能解開由本網站壓縮的影片。");
  }
  let flags;
  if (isKeyFrame) {
    h264ReadUnsigned(reader);
    flags = bitReaderGet(reader, 2);
  } else {
    flags = bitReaderGet(reader, 3);
  }
  if (flags !== 0) {
    throw new Error("這支影片的參考幀設定不同，本網站只能解開由本網站壓縮的影片。");
  }
  return { isKeyFrame: isKeyFrame, qp: pps.baseQp + h264ReadSigned(reader) };
}
