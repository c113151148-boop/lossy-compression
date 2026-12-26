/**
 * @file jpeg-steps.js - JPEG 的四個步驟，壓縮與解壓縮共用
 *
 * 1. 色彩轉換：RGB 換成亮度 Y 與顏色 Cb、Cr，顏色可以縮小一半再存。
 * 2. DCT：把 8x8 個像素改寫成 64 種紋理的份量。
 * 3. 量化：每個份量除以量化值再四捨五入，失真主要發生在這裡。
 * 4. 霍夫曼編碼：常出現的符號用短代碼，少出現的用長代碼。
 * 每個步驟都有正向（壓縮）與反向（解壓縮）兩種函式。
 */

/* ---------- 標準表格 ---------- */

/**
 * Zigzag 掃描順序：第 k 個要讀的係數，在 8x8 方塊裡的位置（列 * 8 + 行）。
 * 從左上角（粗紋理）斜著走到右下角（細紋理），
 * 這樣量化後變成 0 的細紋理會集中在尾巴，方便一次略過。
 */
const JPEG_ZIGZAG = new Uint8Array([
   0,  1,  8, 16,  9,  2,  3, 10,
  17, 24, 32, 25, 18, 11,  4,  5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13,  6,  7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63
]);

/**
 * 亮度的量化表：JPEG 標準附錄 K 建議的數值，當作品質 50 的基準。
 * 數字越大，該紋理存得越粗。右下角（細紋理）的數字大，因為人眼較不敏感。
 */
const JPEG_BASE_LUMA_TABLE = [
  16, 11, 10, 16,  24,  40,  51,  61,
  12, 12, 14, 19,  26,  58,  60,  55,
  14, 13, 16, 24,  40,  57,  69,  56,
  14, 17, 22, 29,  51,  87,  80,  62,
  18, 22, 37, 56,  68, 109, 103,  77,
  24, 35, 55, 64,  81, 104, 113,  92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103,  99
];

/** 色度的量化表。人眼對顏色更遲鈍，所以數字更大。 */
const JPEG_BASE_CHROMA_TABLE = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99
];

/* ---------- 步驟 1：色彩轉換與色度縮減 ---------- */

/**
 * 四捨五入，並限制在 0 到 255。
 * @param {number} value - 任意數字
 * @returns {number} 0 到 255 的整數
 */
function clampToByte(value) {
  if (value < 0) {
    return 0;
  }
  if (value > 255) {
    return 255;
  }
  return Math.round(value);
}

/**
 * 把 RGBA 影像拆成 Y、Cb、Cr 三個平面。
 * 超出影像的部分重複使用最邊緣的像素，避免產生假的邊界。
 * @param {Uint8ClampedArray} rgba - RGBA 像素
 * @param {number} width - 影像寬度
 * @param {number} height - 影像高度
 * @param {number} paddedWidth - 補滿到方塊整數倍後的寬度
 * @param {number} paddedHeight - 補滿到方塊整數倍後的高度
 * @returns {Object} { luma, blue, red } 三個平面
 */
function jpegRgbaToPlanes(rgba, width, height, paddedWidth, paddedHeight) {
  const size = paddedWidth * paddedHeight;
  const luma = new Uint8Array(size);
  const blue = new Uint8Array(size);
  const red = new Uint8Array(size);

  for (let y = 0; y < paddedHeight; y += 1) {
    const sourceY = Math.min(y, height - 1);
    for (let x = 0; x < paddedWidth; x += 1) {
      const sourceX = Math.min(x, width - 1);
      const from = (sourceY * width + sourceX) * 4;
      const to = y * paddedWidth + x;
      const r = rgba[from];
      const g = rgba[from + 1];
      const b = rgba[from + 2];
      luma[to] = clampToByte(0.299 * r + 0.587 * g + 0.114 * b);
      blue[to] = clampToByte(128 - 0.168736 * r - 0.331264 * g + 0.5 * b);
      red[to] = clampToByte(128 + 0.5 * r - 0.418688 * g - 0.081312 * b);
    }
  }
  return { luma: luma, blue: blue, red: red };
}

/**
 * 色度縮減：每 2x2 個像素取平均，變成 1 個。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} width - 平面寬度
 * @param {number} height - 平面高度
 * @returns {Uint8Array} 長寬各縮小一半的平面
 */
function jpegHalvePlane(plane, width, height) {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const result = new Uint8Array(halfWidth * halfHeight);
  for (let y = 0; y < halfHeight; y += 1) {
    for (let x = 0; x < halfWidth; x += 1) {
      const topLeft = y * 2 * width + x * 2;
      const sum = plane[topLeft] + plane[topLeft + 1] +
                  plane[topLeft + width] + plane[topLeft + width + 1];
      result[y * halfWidth + x] = (sum + 2) >> 2;
    }
  }
  return result;
}

/**
 * 解壓縮用：把 Y、Cb、Cr 合回 RGBA。
 * 縮小過的顏色平面直接重複使用同一個值放大回來。
 * @param {Object[]} components - Y、Cb、Cr 三個平面的資料
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {number} maxHorizontal - 所有平面中最大的水平取樣倍率
 * @param {number} maxVertical - 所有平面中最大的垂直取樣倍率
 * @returns {Uint8ClampedArray} RGBA 像素
 */
function jpegPlanesToRgba(components, width, height, maxHorizontal, maxVertical) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const isGray = components.length === 1;
  const lumaPart = components[0];

  for (let y = 0; y < height; y += 1) {
    const lumaRow = Math.floor(y * lumaPart.vertical / maxVertical) * lumaPart.stride;
    for (let x = 0; x < width; x += 1) {
      const to = (y * width + x) * 4;
      const lumaX = Math.floor(x * lumaPart.horizontal / maxHorizontal);
      const luma = lumaPart.plane[lumaRow + lumaX];
      if (isGray) {
        rgba[to] = luma;
        rgba[to + 1] = luma;
        rgba[to + 2] = luma;
      } else {
        const blue = jpegSamplePlane(components[1], x, y, maxHorizontal, maxVertical) - 128;
        const red = jpegSamplePlane(components[2], x, y, maxHorizontal, maxVertical) - 128;
        // Uint8ClampedArray 會自動四捨五入並限制在 0 到 255
        rgba[to] = luma + 1.402 * red;
        rgba[to + 1] = luma - 0.344136 * blue - 0.714136 * red;
        rgba[to + 2] = luma + 1.772 * blue;
      }
      rgba[to + 3] = 255;
    }
  }
  return rgba;
}

/**
 * 找出原圖座標 (x, y) 對應到某個平面的哪一個值。
 * @param {Object} component - 一個平面的資料與取樣倍率
 * @param {number} x - 原圖的 x 座標
 * @param {number} y - 原圖的 y 座標
 * @param {number} maxHorizontal - 所有平面中最大的水平取樣倍率
 * @param {number} maxVertical - 所有平面中最大的垂直取樣倍率
 * @returns {number} 平面上的值
 */
function jpegSamplePlane(component, x, y, maxHorizontal, maxVertical) {
  const planeX = Math.floor(x * component.horizontal / maxHorizontal);
  const planeY = Math.floor(y * component.vertical / maxVertical);
  return component.plane[planeY * component.stride + planeX];
}

/* ---------- 步驟 2：離散餘弦轉換（DCT） ---------- */

/**
 * 建立 DCT 的矩陣 A。第 0 列是平的，第 7 列變化最快。
 * @returns {Float64Array} 8x8 矩陣，一列接一列
 */
function createDctMatrix() {
  const matrix = new Float64Array(64);
  for (let row = 0; row < 8; row += 1) {
    let scale = Math.sqrt(2 / 8);
    if (row === 0) {
      scale = Math.sqrt(1 / 8);
    }
    for (let column = 0; column < 8; column += 1) {
      matrix[row * 8 + column] =
        scale * Math.cos(((2 * column + 1) * row * Math.PI) / 16);
    }
  }
  return matrix;
}

/** DCT 的矩陣 A，程式載入時只算一次。 */
const JPEG_DCT_MATRIX = createDctMatrix();

/** DCT 算到一半的結果。重複使用同一塊記憶體，避免每個方塊都重新配置。 */
const jpegDctTemporary = new Float64Array(64);

/**
 * 正向 DCT：係數 = A × 像素 × A 的轉置。
 * @param {Float64Array} input - 64 個像素（已減 128）
 * @param {Float64Array} output - 存放 64 個係數的陣列
 */
function jpegForwardDct(input, output) {
  const a = JPEG_DCT_MATRIX;
  const temporary = jpegDctTemporary;

  // 先算 temporary = A * X（直的方向）
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      let sum = 0;
      for (let k = 0; k < 8; k += 1) {
        sum += a[row * 8 + k] * input[k * 8 + column];
      }
      temporary[row * 8 + column] = sum;
    }
  }
  // 再算 output = temporary * A 的轉置（橫的方向）
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      let sum = 0;
      for (let k = 0; k < 8; k += 1) {
        sum += temporary[row * 8 + k] * a[column * 8 + k];
      }
      output[row * 8 + column] = sum;
    }
  }
}

/**
 * 反向 DCT：像素 = A 的轉置 × 係數 × A。
 * @param {Float64Array} input - 64 個係數
 * @param {Float64Array} output - 存放 64 個像素的陣列
 */
function jpegInverseDct(input, output) {
  const a = JPEG_DCT_MATRIX;
  const temporary = jpegDctTemporary;

  // temporary = A 的轉置 * Θ
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      let sum = 0;
      for (let k = 0; k < 8; k += 1) {
        sum += a[k * 8 + row] * input[k * 8 + column];
      }
      temporary[row * 8 + column] = sum;
    }
  }
  // output = temporary * A
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      let sum = 0;
      for (let k = 0; k < 8; k += 1) {
        sum += temporary[row * 8 + k] * a[k * 8 + column];
      }
      output[row * 8 + column] = sum;
    }
  }
}

/* ---------- 步驟 3：量化 ---------- */

/**
 * 依照品質調整基準量化表。
 * 品質 50 用原表；越低就把除數放大，越高就把除數縮小。
 * @param {number[]} baseTable - 品質 50 的基準量化表
 * @param {number} quality - 品質，1 到 100
 * @returns {Uint8Array} 64 個量化值
 */
function jpegCreateQuantTable(baseTable, quality) {
  let scale;
  if (quality < 50) {
    scale = 5000 / quality;
  } else {
    scale = 200 - quality * 2;
  }

  const table = new Uint8Array(64);
  for (let i = 0; i < 64; i += 1) {
    let value = Math.floor((baseTable[i] * scale + 50) / 100);
    if (value < 1) {
      value = 1; // 除數不能是 0
    }
    if (value > 255) {
      value = 255; // JPEG 基本格式每個值只用 1 byte 存
    }
    table[i] = value;
  }
  return table;
}

/**
 * 量化一個方塊，並依 Zigzag 順序存進 output。
 * @param {Float64Array} coefficients - 64 個 DCT 係數
 * @param {Uint8Array} table - 量化表
 * @param {Int16Array} output - 存放量化結果的陣列
 * @param {number} offset - 從 output 的第幾格開始放
 * @returns {number} 變成 0 的係數個數，供畫面顯示統計
 */
function jpegQuantizeBlock(coefficients, table, output, offset) {
  let zeroCount = 0;
  for (let k = 0; k < 64; k += 1) {
    const position = JPEG_ZIGZAG[k];
    const level = Math.round(coefficients[position] / table[position]);
    output[offset + k] = level;
    if (level === 0) {
      zeroCount += 1;
    }
  }
  return zeroCount;
}

/**
 * 反量化：乘回量化值。四捨五入時丟掉的部分救不回來。
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} offset - 這一塊從 levels 的第幾格開始
 * @param {Uint16Array} table - 量化表
 * @param {Float64Array} coefficients - 存放 64 個係數的陣列
 */
function jpegDequantizeBlock(levels, offset, table, coefficients) {
  for (let k = 0; k < 64; k += 1) {
    const position = JPEG_ZIGZAG[k];
    coefficients[position] = levels[offset + k] * table[position];
  }
}

/* ---------- 步驟 4：霍夫曼編碼 ---------- */

/**
 * 依照每個符號的出現次數，算出霍夫曼代碼的長度。
 * @param {Float64Array} frequencies - 符號 0 到 255 各出現幾次
 * @returns {Object} counts[長度] 是該長度的代碼個數，symbols 是由短到長排好的符號
 */
function jpegBuildCodeLengths(frequencies) {
  // 多放一個只出現 1 次的假符號 256，讓它占用「全部都是 1」的代碼，
  // 因為 JPEG 規定不能使用全 1 的代碼。
  const weights = new Float64Array(257);
  for (let i = 0; i < 256; i += 1) {
    weights[i] = frequencies[i];
  }
  weights[256] = 1;

  const codeLength = new Int32Array(257);
  // nextInGroup 把同一棵子樹裡的符號串成一條鏈
  const nextInGroup = new Int32Array(257).fill(-1);

  // 建樹：每次挑兩個最少的合併，直到只剩一組
  while (true) {
    const smallest = jpegFindSmallest(weights, -1);
    const second = jpegFindSmallest(weights, smallest);
    if (second === -1) {
      break;
    }
    weights[smallest] += weights[second];
    weights[second] = 0;

    // 合併後，兩組裡每個符號的代碼都多一個位元
    let member = smallest;
    codeLength[member] += 1;
    while (nextInGroup[member] !== -1) {
      member = nextInGroup[member];
      codeLength[member] += 1;
    }
    nextInGroup[member] = second; // 把兩條鏈接在一起
    member = second;
    codeLength[member] += 1;
    while (nextInGroup[member] !== -1) {
      member = nextInGroup[member];
      codeLength[member] += 1;
    }
  }

  // 統計每種長度有幾個
  const counts = new Int32Array(258);
  for (let i = 0; i < 257; i += 1) {
    if (codeLength[i] > 0) {
      counts[codeLength[i]] += 1;
    }
  }
  jpegLimitCodeLengths(counts);

  // 移除假符號：它一定是最長的那一個
  let longest = 16;
  while (longest > 0 && counts[longest] === 0) {
    longest -= 1;
  }
  counts[longest] -= 1;

  // 依原本的長度由短到長列出符號
  const symbols = [];
  for (let length = 1; length < 258; length += 1) {
    for (let i = 0; i < 256; i += 1) {
      if (codeLength[i] === length) {
        symbols.push(i);
      }
    }
  }
  return { counts: counts.slice(0, 17), symbols: symbols };
}

/**
 * 找出現次數最少（但大於 0）的符號；次數相同時選編號大的。
 * @param {Float64Array} weights - 每個符號的次數
 * @param {number} excluded - 要跳過的符號，-1 代表不跳過
 * @returns {number} 符號編號，找不到時是 -1
 */
function jpegFindSmallest(weights, excluded) {
  let best = -1;
  for (let i = 0; i < weights.length; i += 1) {
    if (weights[i] > 0 && i !== excluded) {
      if (best === -1 || weights[i] <= weights[best]) {
        best = i;
      }
    }
  }
  return best;
}

/**
 * 把太長的代碼縮短，因為 JPEG 規定代碼最長 16 個位元。
 * 一對太長的代碼往上搬：其中一個接到較短代碼的位置，把那個代碼加長 1 個位元。
 * @param {Int32Array} counts - 每種長度的代碼個數，直接改寫
 */
function jpegLimitCodeLengths(counts) {
  for (let length = counts.length - 1; length > 16; length -= 1) {
    while (counts[length] > 0) {
      let shorter = length - 2;
      while (counts[shorter] === 0) {
        shorter -= 1;
      }
      counts[length] -= 2;
      counts[length - 1] += 1;
      counts[shorter + 1] += 2;
      counts[shorter] -= 1;
    }
  }
}

/**
 * 壓縮用：把代碼長度轉成「符號 -> 代碼」的對照表。
 * @param {Object} huffman - 一張霍夫曼表 { counts, symbols }
 * @returns {Object} codes[符號] 是代碼，lengths[符號] 是代碼有幾個位元
 */
function jpegCreateEncodeTable(huffman) {
  const codes = new Uint16Array(256);
  const lengths = new Uint8Array(256);
  let code = 0;
  let index = 0;
  for (let length = 1; length <= 16; length += 1) {
    for (let i = 0; i < huffman.counts[length]; i += 1) {
      const symbol = huffman.symbols[index];
      codes[symbol] = code;
      lengths[symbol] = length;
      code += 1;
      index += 1;
    }
    code = code << 1; // 長度加 1，代碼後面補一個 0
  }
  return { codes: codes, lengths: lengths };
}

/**
 * 解壓縮用：把「接下來的 16 個位元」直接當成索引去查表。
 * @param {Object} huffman - 一張霍夫曼表 { counts, symbols }
 * @returns {Uint16Array} 每一格存 長度 * 256 + 符號；0 代表沒有這個代碼
 */
function jpegCreateDecodeTable(huffman) {
  const lookup = new Uint16Array(65536);
  let code = 0;
  let index = 0;
  for (let length = 1; length <= 16; length += 1) {
    for (let i = 0; i < huffman.counts[length]; i += 1) {
      // 前 length 個位元固定是 code，後面隨便什麼都算同一個符號
      const first = code << (16 - length);
      const last = first + (1 << (16 - length));
      lookup.fill(length * 256 + huffman.symbols[index], first, last);
      code += 1;
      index += 1;
    }
    code = code << 1;
  }
  return lookup;
}

/**
 * 從位元流讀出一個霍夫曼符號。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Uint16Array} lookup - 查詢表，由 jpegCreateDecodeTable 建立
 * @returns {number} 符號，0 到 255
 */
function jpegReadSymbol(reader, lookup) {
  const entry = lookup[bitReaderPeek16(reader)];
  if (entry === 0) {
    throw new Error("JPEG 資料損壞：找不到對應的霍夫曼代碼。");
  }
  bitReaderSkip(reader, entry >> 8);
  return entry & 255;
}
