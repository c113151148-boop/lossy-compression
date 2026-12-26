/**
 * @file h264-common.js - H.264 共用的表格與資料格式
 *
 * H.264 把畫面切成 16x16 的巨集區塊（Macroblock），再切成 4x4 的小塊來轉換。
 * 這裡放標準規定的表格、一張畫面與一個巨集區塊的資料格式，以及 RGB 與 YUV 的換算。
 * 影片的顏色固定縮小一半儲存（4:2:0），亮度範圍是 16 到 235。
 */

/* ---------- 標準表格 ---------- */

/** 巨集區塊（Macroblock，16x16 像素）的種類 */
const H264_MB_INTRA4 = 0;  // 幀內預測，切成 16 個 4x4 小塊分別預測
const H264_MB_INTRA16 = 1; // 幀內預測，整塊 16x16 一起預測
const H264_MB_INTER = 2;   // 動態補償，從前一幀搬過來再修正
const H264_MB_SKIP = 3;    // 直接照抄前一幀，不存任何修正

/** 4x4 小塊的編碼順序：第 n 塊在巨集區塊裡的第幾行、第幾列 */
const H264_BLOCK_X = [0, 1, 0, 1, 2, 3, 2, 3, 0, 1, 0, 1, 2, 3, 2, 3];
const H264_BLOCK_Y = [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3];

/** 4x4 的 Zigzag 順序（列 * 4 + 行） */
const H264_ZIGZAG = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15];

/**
 * 量化用的乘數。
 * 第一層索引是 QP 除以 6 的餘數；第二層依係數位置分成三類：
 *   0：行與列都是偶數   1：行與列都是奇數   2：其他
 */
const H264_QUANT_SCALE = [
  [13107, 5243, 8066], [11916, 4660, 7490], [10082, 4194, 6554],
  [9362, 3647, 5825], [8192, 3355, 5243], [7282, 2893, 4559]
];

/** 反量化用的乘數，索引方式和 H264_QUANT_SCALE 相同。 */
const H264_DEQUANT_SCALE = [
  [10, 16, 13], [11, 18, 14], [13, 20, 16],
  [14, 23, 18], [16, 25, 20], [18, 29, 23]
];

/** 4x4 的每個位置屬於哪一類，見 H264_QUANT_SCALE。 */
const H264_POSITION_CLASS = [0, 2, 0, 2, 2, 1, 2, 1, 0, 2, 0, 2, 2, 1, 2, 1];

/** 亮度的 QP 對應到色度的 QP：QP 很大時，顏色不要壓得那麼兇 */
const H264_CHROMA_QP = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 34,
  35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39
];

/**
 * CBP 記錄「哪幾個 8x8 區域有殘差」。
 * 常見的組合用短代碼，這兩張表是「代碼編號 -> CBP」。
 */
const H264_CBP_INTRA = [
  47, 31, 15, 0, 23, 27, 29, 30, 7, 11, 13, 14, 39, 43, 45, 46,
  16, 3, 5, 10, 12, 19, 21, 26, 28, 35, 37, 42, 44, 1, 2, 4,
  8, 17, 18, 20, 24, 6, 9, 22, 25, 32, 33, 34, 36, 40, 38, 41
];

/** 動態補償使用的 CBP 代碼表。 */
const H264_CBP_INTER = [
  0, 16, 1, 2, 4, 8, 32, 3, 5, 10, 12, 15, 47, 7, 11, 13,
  14, 6, 9, 31, 35, 37, 42, 44, 33, 34, 36, 40, 39, 43, 45, 46,
  17, 18, 20, 24, 19, 21, 26, 28, 23, 27, 29, 30, 22, 25, 38, 41
];

/**
 * CAVLC 的 coeff_token 表：同時表示「有幾個非零係數」和「結尾有幾個 ±1」。
 * 索引是 非零個數 * 4 + 結尾 ±1 的個數。
 * 四張表依照鄰居的忙碌程度選用；LENGTH 是代碼長度，CODE 是代碼內容。
 */
const H264_COEFF_TOKEN_LENGTH = [
  [1, 0, 0, 0, 6, 2, 0, 0, 8, 6, 3, 0, 9, 8, 7, 5, 10, 9, 8, 6,
   11, 10, 9, 7, 13, 11, 10, 8, 13, 13, 11, 9, 13, 13, 13, 10,
   14, 14, 13, 11, 14, 14, 14, 13, 15, 15, 14, 14, 15, 15, 15, 14,
   16, 15, 15, 15, 16, 16, 16, 15, 16, 16, 16, 16, 16, 16, 16, 16],
  [2, 0, 0, 0, 6, 2, 0, 0, 6, 5, 3, 0, 7, 6, 6, 4, 8, 6, 6, 4,
   8, 7, 7, 5, 9, 8, 8, 6, 11, 9, 9, 6, 11, 11, 11, 7,
   12, 11, 11, 9, 12, 12, 12, 11, 12, 12, 12, 11, 13, 13, 13, 12,
   13, 13, 13, 13, 13, 14, 13, 13, 14, 14, 14, 13, 14, 14, 14, 14],
  [4, 0, 0, 0, 6, 4, 0, 0, 6, 5, 4, 0, 6, 5, 5, 4, 7, 5, 5, 4,
   7, 5, 5, 4, 7, 6, 6, 4, 7, 6, 6, 4, 8, 7, 7, 5,
   8, 8, 7, 6, 9, 8, 8, 7, 9, 9, 8, 8, 9, 9, 9, 8,
   10, 9, 9, 9, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10],
  [6, 0, 0, 0, 6, 6, 0, 0, 6, 6, 6, 0, 6, 6, 6, 6, 6, 6, 6, 6,
   6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
   6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
   6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6]
];

/** coeff_token 表的代碼內容，索引方式和 H264_COEFF_TOKEN_LENGTH 相同。 */
const H264_COEFF_TOKEN_CODE = [
  [1, 0, 0, 0, 5, 1, 0, 0, 7, 4, 1, 0, 7, 6, 5, 3, 7, 6, 5, 3,
   7, 6, 5, 4, 15, 6, 5, 4, 11, 14, 5, 4, 8, 10, 13, 4,
   15, 14, 9, 4, 11, 10, 13, 12, 15, 14, 9, 12, 11, 10, 13, 8,
   15, 1, 9, 12, 11, 14, 13, 8, 7, 10, 9, 12, 4, 6, 5, 8],
  [3, 0, 0, 0, 11, 2, 0, 0, 7, 7, 3, 0, 7, 10, 9, 5, 7, 6, 5, 4,
   4, 6, 5, 6, 7, 6, 5, 8, 15, 6, 5, 4, 11, 14, 13, 4,
   15, 10, 9, 4, 11, 14, 13, 12, 8, 10, 9, 8, 15, 14, 13, 12,
   11, 10, 9, 12, 7, 11, 6, 8, 9, 8, 10, 1, 7, 6, 5, 4],
  [15, 0, 0, 0, 15, 14, 0, 0, 11, 15, 13, 0, 8, 12, 14, 12, 15, 10, 11, 11,
   11, 8, 9, 10, 9, 14, 13, 9, 8, 10, 9, 8, 15, 14, 13, 13,
   11, 14, 10, 12, 15, 10, 13, 12, 11, 14, 9, 12, 8, 10, 13, 8,
   13, 7, 9, 12, 9, 12, 11, 10, 5, 8, 7, 6, 1, 4, 3, 2],
  [3, 0, 0, 0, 0, 1, 0, 0, 4, 5, 6, 0, 8, 9, 10, 11, 12, 13, 14, 15,
   16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
   32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47,
   48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63]
];

/** 色度 DC 只有 4 個係數，用自己的小表 */
const H264_CHROMA_TOKEN_LENGTH = [2, 0, 0, 0, 6, 1, 0, 0, 6, 6, 3, 0, 6, 7, 7, 6, 6, 8, 8, 7];
const H264_CHROMA_TOKEN_CODE = [1, 0, 0, 0, 7, 1, 0, 0, 4, 6, 1, 0, 3, 3, 2, 5, 2, 3, 2, 0];

/** total_zeros：最後一個非零係數之前，一共夾了幾個 0。第一層索引是 非零個數 - 1 */
const H264_TOTAL_ZEROS_LENGTH = [
  [1, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9],
  [3, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 6, 6, 6, 6],
  [4, 3, 3, 3, 4, 4, 3, 3, 4, 5, 5, 6, 5, 6],
  [5, 3, 4, 4, 3, 3, 3, 4, 3, 4, 5, 5, 5],
  [4, 4, 4, 3, 3, 3, 3, 3, 4, 5, 4, 5],
  [6, 5, 3, 3, 3, 3, 3, 3, 4, 3, 6],
  [6, 5, 3, 3, 3, 2, 3, 4, 3, 6],
  [6, 4, 5, 3, 2, 2, 3, 3, 6],
  [6, 6, 4, 2, 2, 3, 2, 5],
  [5, 5, 3, 2, 2, 2, 4],
  [4, 4, 3, 3, 1, 3],
  [4, 4, 2, 1, 3],
  [3, 3, 1, 2],
  [2, 2, 1],
  [1, 1]
];

/** total_zeros 表的代碼內容，索引方式和 H264_TOTAL_ZEROS_LENGTH 相同。 */
const H264_TOTAL_ZEROS_CODE = [
  [1, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 1],
  [7, 6, 5, 4, 3, 5, 4, 3, 2, 3, 2, 3, 2, 1, 0],
  [5, 7, 6, 5, 4, 3, 4, 3, 2, 3, 2, 1, 1, 0],
  [3, 7, 5, 4, 6, 5, 4, 3, 3, 2, 2, 1, 0],
  [5, 4, 3, 7, 6, 5, 4, 3, 2, 1, 1, 0],
  [1, 1, 7, 6, 5, 4, 3, 2, 1, 1, 0],
  [1, 1, 5, 4, 3, 3, 2, 1, 1, 0],
  [1, 1, 1, 3, 3, 2, 2, 1, 0],
  [1, 0, 1, 3, 2, 1, 1, 1],
  [1, 0, 1, 3, 2, 1, 1],
  [0, 1, 1, 2, 1, 3],
  [0, 1, 1, 1, 1],
  [0, 1, 1, 1],
  [0, 1, 1],
  [0, 1]
];

/** 色度 DC 使用的 total_zeros 表。 */
const H264_CHROMA_ZEROS_LENGTH = [[1, 2, 3, 3], [1, 2, 2], [1, 1]];
const H264_CHROMA_ZEROS_CODE = [[1, 1, 1, 0], [1, 1, 0], [1, 0]];

/** run_before：這個係數前面緊接著幾個 0。第一層索引是 min(剩下的 0, 7) - 1 */
const H264_RUN_LENGTH = [
  [1, 1], [1, 2, 2], [2, 2, 2, 2], [2, 2, 2, 3, 3], [2, 2, 3, 3, 3, 3],
  [2, 3, 3, 3, 3, 3, 3],
  [3, 3, 3, 3, 3, 3, 3, 4, 5, 6, 7, 8, 9, 10, 11]
];

/** run_before 表的代碼內容，索引方式和 H264_RUN_LENGTH 相同。 */
const H264_RUN_CODE = [
  [1, 0], [1, 1, 0], [3, 2, 1, 0], [3, 2, 1, 1, 0], [3, 2, 3, 2, 1, 0],
  [3, 0, 1, 3, 2, 5, 4],
  [7, 6, 5, 4, 3, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1]
];

/** 去方塊濾波的門檻（邊界兩側的差異），索引是 QP（0 到 51）。 */
const H264_DEBLOCK_ALPHA = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 5, 6, 7, 8, 9, 10, 12, 13,
  15, 17, 20, 22, 25, 28, 32, 36, 40, 45, 50, 56, 63, 71, 80, 90, 101, 113, 127,
  144, 162, 182, 203, 226, 255, 255
];

/** 去方塊濾波的門檻（同一側相鄰像素的差異），索引是 QP。 */
const H264_DEBLOCK_BETA = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4,
  6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16,
  17, 17, 18, 18
];

/** 一般濾波最多可以改變多少。三列分別對應邊界強度 1、2、3，索引是 QP。 */
const H264_DEBLOCK_TC0 = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1,
   1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1,
   1, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 7, 8, 8, 10, 11, 12, 13, 15, 17],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1,
   1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13, 14, 16, 18, 20, 23, 25]
];

/* ---------- 一張畫面 ---------- */

/**
 * 建立一張空白畫面，同時記錄每個巨集區塊的預測方式，給鄰居參考。
 * @param {number} mbColumns - 巨集區塊的行數
 * @param {number} mbRows - 巨集區塊的列數
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @returns {Object} 畫面的像素與每個區塊的資訊
 */
function h264CreatePicture(mbColumns, mbRows, qp) {
  const width = mbColumns * 16;
  const height = mbRows * 16;
  const mbCount = mbColumns * mbRows;
  return {
    mbColumns: mbColumns,
    mbRows: mbRows,
    width: width,
    height: height,
    qp: qp,

    // 像素：Y 是完整大小，U（Cb）、V（Cr）長寬各一半
    y: new Uint8Array(width * height),
    u: new Uint8Array((width * height) / 4),
    v: new Uint8Array((width * height) / 4),

    // 每個巨集區塊一格
    mbTypes: new Int8Array(mbCount),
    motionX: new Int16Array(mbCount), // 移動向量，單位是 1/4 像素
    motionY: new Int16Array(mbCount),

    // 每個 4x4 小塊一格：有幾個非零係數、用哪種幀內預測模式
    lumaTotals: new Uint8Array(mbCount * 16),
    uTotals: new Uint8Array(mbCount * 4),
    vTotals: new Uint8Array(mbCount * 4),
    intra4Modes: new Int8Array(mbCount * 16)
  };
}

/**
 * 記下這個巨集區塊的預測方式，給後面的鄰居參考。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264StoreMacroblockInfo(picture, mb, mbX, mbY) {
  const mbIndex = mbY * picture.mbColumns + mbX;
  picture.mbTypes[mbIndex] = mb.type;
  picture.motionX[mbIndex] = mb.motionX;
  picture.motionY[mbIndex] = mb.motionY;

  const stride = picture.mbColumns * 4;
  for (let block = 0; block < 16; block += 1) {
    let mode = 2; // 不是 INTRA4 的區塊，一律當成 DC 模式（2）
    if (mb.type === H264_MB_INTRA4) {
      mode = mb.intra4Modes[block];
    }
    const at = (mbY * 4 + H264_BLOCK_Y[block]) * stride + mbX * 4 + H264_BLOCK_X[block];
    picture.intra4Modes[at] = mode;
  }
}

/**
 * 把畫面裁成實際大小（去掉補滿 16 倍數的部分）。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} width - 實際寬度
 * @param {number} height - 實際高度
 * @returns {Object} 緊密排列的 { y, u, v }
 */
function h264CropPicture(picture, width, height) {
  return {
    y: h264CropPlane(picture.y, picture.width, width, height),
    u: h264CropPlane(picture.u, picture.width / 2, width / 2, height / 2),
    v: h264CropPlane(picture.v, picture.width / 2, width / 2, height / 2)
  };
}

/**
 * 裁切一個平面。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} width - 裁切後的寬度
 * @param {number} height - 裁切後的高度
 * @returns {Uint8Array} 裁切後的平面
 */
function h264CropPlane(plane, stride, width, height) {
  const result = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    result.set(plane.subarray(y * stride, y * stride + width), y * width);
  }
  return result;
}

/* ---------- 一個巨集區塊 ---------- */

/**
 * 建立一個巨集區塊的內容，也就是「要寫進檔案的東西」。
 * 編碼器把它填好後寫出去，解碼器讀進來後照著還原。
 * @returns {Object} 預測方式、移動向量與量化後的係數
 */
function h264CreateMacroblock() {
  return {
    type: H264_MB_SKIP,
    intra16Mode: 0,
    chromaMode: 0,
    intra4Modes: new Int8Array(16),
    motionX: 0,
    motionY: 0,
    codedBlockPattern: 0,                // 哪些區域有殘差
    lumaLevels: new Int32Array(16 * 16), // 16 個 4x4 小塊，每塊 16 個量化係數
    lumaDcLevels: new Int32Array(16),    // 只有 INTRA16 使用
    chromaDcLevels: new Int32Array(8),   // U 的 4 個，接著 V 的 4 個
    chromaAcLevels: new Int32Array(8 * 16)
  };
}

/**
 * 清空上一個巨集區塊留下的係數。
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 */
function h264ClearLevels(mb) {
  mb.codedBlockPattern = 0;
  mb.lumaLevels.fill(0);
  mb.lumaDcLevels.fill(0);
  mb.chromaDcLevels.fill(0);
  mb.chromaAcLevels.fill(0);
}

/**
 * 判斷是不是幀內預測。
 * @param {number} type - 巨集區塊的種類
 * @returns {boolean} 是幀內預測時為 true
 */
function h264IsIntra(type) {
  return type === H264_MB_INTRA4 || type === H264_MB_INTRA16;
}

/* ---------- 預測結果的暫存區 ---------- */

/** 預測結果。編碼器與解碼器都會用到，重複使用同一塊記憶體，不必每個區塊都重新配置。 */
const h264LumaPrediction = new Int32Array(256);                         // 16x16 亮度
const h264ChromaPredictions = [new Int32Array(64), new Int32Array(64)]; // U、V 各 8x8
const h264Intra4Prediction = new Int32Array(16);                        // 一個 4x4 小塊

/**
 * 把像素值限制在 0 到 255。
 * @param {number} value - 任意整數
 * @returns {number} 0 到 255 的整數
 */
function h264Clamp(value) {
  if (value < 0) {
    return 0;
  }
  if (value > 255) {
    return 255;
  }
  return value;
}

/* ---------- 色彩轉換 ---------- */

/**
 * 把 RGBA 影像換成 Y、U、V，寫進 picture。
 * 影像不是 16 的倍數時，右邊和下面重複邊緣像素補滿。
 * @param {Uint8ClampedArray} rgba - RGBA 像素
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {Object} picture - 要寫入的畫面
 */
function h264RgbaToPicture(rgba, width, height, picture) {
  for (let y = 0; y < picture.height; y += 1) {
    const sourceRow = Math.min(y, height - 1) * width;
    for (let x = 0; x < picture.width; x += 1) {
      const from = (sourceRow + Math.min(x, width - 1)) * 4;
      const value = 16 + 0.256788 * rgba[from] + 0.504129 * rgba[from + 1] +
                    0.097906 * rgba[from + 2];
      picture.y[y * picture.width + x] = Math.round(value);
    }
  }

  const chromaWidth = picture.width / 2;
  const chromaHeight = picture.height / 2;
  for (let y = 0; y < chromaHeight; y += 1) {
    const row0 = Math.min(y * 2, height - 1) * width;
    const row1 = Math.min(y * 2 + 1, height - 1) * width;
    for (let x = 0; x < chromaWidth; x += 1) {
      const x0 = Math.min(x * 2, width - 1);
      const x1 = Math.min(x * 2 + 1, width - 1);
      const a = (row0 + x0) * 4;
      const b = (row0 + x1) * 4;
      const c = (row1 + x0) * 4;
      const d = (row1 + x1) * 4;
      const red = (rgba[a] + rgba[b] + rgba[c] + rgba[d]) / 4;
      const green = (rgba[a + 1] + rgba[b + 1] + rgba[c + 1] + rgba[d + 1]) / 4;
      const blue = (rgba[a + 2] + rgba[b + 2] + rgba[c + 2] + rgba[d + 2]) / 4;
      const at = y * chromaWidth + x;
      picture.u[at] = Math.round(128 - 0.148223 * red - 0.290993 * green + 0.439216 * blue);
      picture.v[at] = Math.round(128 + 0.439216 * red - 0.367788 * green - 0.071427 * blue);
    }
  }
}

/**
 * 把 Y、U、V 換回 RGBA，播放解壓縮結果時使用。
 * @param {Object} frame - 一幀畫面 { y, u, v }
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {Uint8ClampedArray} rgba - 存放結果的陣列，超出 0 到 255 時會自動限制
 */
function h264PlanesToRgba(frame, width, height, rgba) {
  const chromaWidth = width / 2;
  for (let y = 0; y < height; y += 1) {
    const chromaRow = (y >> 1) * chromaWidth;
    for (let x = 0; x < width; x += 1) {
      const luma = 1.164384 * (frame.y[y * width + x] - 16);
      const u = frame.u[chromaRow + (x >> 1)] - 128;
      const v = frame.v[chromaRow + (x >> 1)] - 128;
      const to = (y * width + x) * 4;
      rgba[to] = luma + 1.596027 * v;
      rgba[to + 1] = luma - 0.391762 * u - 0.812968 * v;
      rgba[to + 2] = luma + 2.017232 * u;
      rgba[to + 3] = 255;
    }
  }
}
