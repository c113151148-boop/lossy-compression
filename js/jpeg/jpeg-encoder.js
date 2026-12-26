/**
 * @file jpeg-encoder.js - JPEG 壓縮的主流程：像素變成 .jpg 檔案
 *
 * 流程：排列方塊 -> 色彩轉換 -> DCT -> 量化 -> 變成符號 -> 霍夫曼編碼 -> 加上檔頭。
 * 每個步驟的計算在 jpeg-steps.js，這裡負責把它們依序串起來，並寫成標準的檔案格式。
 */

/* ---------- 主流程 ---------- */

/**
 * 壓縮一張影像。
 * @param {Object} image - 影像 { width, height, data }，data 是 RGBA 像素
 * @param {Object} options - { quality: 1 到 100, halveChroma: true 代表顏色縮小一半（4:2:0） }
 * @returns {Object} { bytes: 檔案內容, stats: 各步驟的統計數字 }
 */
function jpegEncode(image, options) {
  const lumaTable = jpegCreateQuantTable(JPEG_BASE_LUMA_TABLE, options.quality);
  const chromaTable = jpegCreateQuantTable(JPEG_BASE_CHROMA_TABLE, options.quality);

  // 步驟 1 到 3
  const layout = jpegCreateLayout(image, options.halveChroma);
  const components = jpegCreateComponents(image, layout, lumaTable, chromaTable);

  // 步驟 4，第一趟：只數每個符號出現幾次，用來建霍夫曼表
  // 第 0、1 張表是亮度的 DC、AC，第 2、3 張表是色度的 DC、AC
  const frequencies = [];
  for (let i = 0; i < 4; i += 1) {
    frequencies.push(new Float64Array(256));
  }
  jpegScanComponents(components, layout, function (tableIndex, symbol) {
    frequencies[tableIndex][symbol] += 1;
  });

  const huffmans = [];
  const encodeTables = [];
  for (let i = 0; i < 4; i += 1) {
    huffmans.push(jpegBuildCodeLengths(frequencies[i]));
    encodeTables.push(jpegCreateEncodeTable(huffmans[i]));
  }

  // 步驟 4，第二趟：真正寫出位元
  const writer = createBitWriter();
  jpegScanComponents(components, layout, function (tableIndex, symbol, extraValue, extraBits) {
    const table = encodeTables[tableIndex];
    bitWriterPut(writer, table.codes[symbol], table.lengths[symbol]);
    if (extraBits > 0) {
      bitWriterPut(writer, extraValue, extraBits);
    }
  });
  bitWriterAlign(writer, 1); // JPEG 規定結尾用 1 補滿
  const scanBytes = jpegStuffBytes(bitWriterFinish(writer));

  const headerBytes = jpegBuildHeader(image, components, lumaTable, chromaTable, huffmans);
  const fileBytes = new Uint8Array(headerBytes.length + scanBytes.length + 2);
  fileBytes.set(headerBytes, 0);
  fileBytes.set(scanBytes, headerBytes.length);
  fileBytes[fileBytes.length - 2] = 0xff; // EOI：檔案結束標記
  fileBytes[fileBytes.length - 1] = 0xd9;

  return {
    bytes: fileBytes,
    stats: jpegCollectStats(components)
  };
}

/**
 * 決定方塊怎麼排。MCU 是 JPEG 的最小編碼單位：
 *   4:2:0 時一個 MCU 是 16x16 像素（4 塊 Y、1 塊 Cb、1 塊 Cr）
 *   4:4:4 時一個 MCU 是 8x8 像素（Y、Cb、Cr 各 1 塊）
 * @param {Object} image - 影像 { width, height, data }，data 是 RGBA 像素
 * @param {boolean} halveChroma - 顏色要不要縮小一半
 * @returns {Object} MCU 的行數與列數，以及補滿後的影像大小
 */
function jpegCreateLayout(image, halveChroma) {
  let lumaSampling = 1;
  if (halveChroma) {
    lumaSampling = 2;
  }
  const mcuSize = 8 * lumaSampling;
  const mcuColumns = Math.ceil(image.width / mcuSize);
  const mcuRows = Math.ceil(image.height / mcuSize);
  return {
    lumaSampling: lumaSampling,
    mcuColumns: mcuColumns,
    mcuRows: mcuRows,
    paddedWidth: mcuColumns * mcuSize,
    paddedHeight: mcuRows * mcuSize
  };
}

/**
 * 把影像拆成 Y、Cb、Cr，各自完成 DCT 與量化。
 * @param {Object} image - 影像 { width, height, data }，data 是 RGBA 像素
 * @param {Object} layout - 方塊的排列方式，由 jpegCreateLayout 建立
 * @param {Uint8Array} lumaTable - 亮度的量化表
 * @param {Uint8Array} chromaTable - 色度的量化表
 * @returns {Object[]} 三個平面，格式見 jpegTransformPlane
 */
function jpegCreateComponents(image, layout, lumaTable, chromaTable) {
  const width = layout.paddedWidth;
  const height = layout.paddedHeight;
  const planes = jpegRgbaToPlanes(image.data, image.width, image.height, width, height);

  let chromaWidth = width;
  let chromaHeight = height;
  let blue = planes.blue;
  let red = planes.red;
  if (layout.lumaSampling === 2) {
    blue = jpegHalvePlane(planes.blue, width, height);
    red = jpegHalvePlane(planes.red, width, height);
    chromaWidth = width / 2;
    chromaHeight = height / 2;
  }

  return [
    jpegTransformPlane(planes.luma, width, height, lumaTable, layout.lumaSampling, 0),
    jpegTransformPlane(blue, chromaWidth, chromaHeight, chromaTable, 1, 1),
    jpegTransformPlane(red, chromaWidth, chromaHeight, chromaTable, 1, 1)
  ];
}

/**
 * 對一整個平面的每個 8x8 方塊做 DCT 與量化。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} width - 平面寬度
 * @param {number} height - 平面高度
 * @param {Uint8Array} table - 量化表
 * @param {number} sampling - 取樣倍率，一個 MCU 裡長寬各有幾塊
 * @param {number} tableId - 0 用亮度的表，1 用色度的表
 * @returns {Object} 量化後的係數與方塊數量
 */
function jpegTransformPlane(plane, width, height, table, sampling, tableId) {
  const blocksWide = width / 8;
  const blocksHigh = height / 8;
  const levels = new Int16Array(blocksWide * blocksHigh * 64);
  const pixels = new Float64Array(64);
  const coefficients = new Float64Array(64);
  let zeroCount = 0;

  for (let blockY = 0; blockY < blocksHigh; blockY += 1) {
    for (let blockX = 0; blockX < blocksWide; blockX += 1) {
      // 取出 8x8 像素，減 128 讓數值以 0 為中心
      for (let y = 0; y < 8; y += 1) {
        const row = (blockY * 8 + y) * width + blockX * 8;
        for (let x = 0; x < 8; x += 1) {
          pixels[y * 8 + x] = plane[row + x] - 128;
        }
      }
      jpegForwardDct(pixels, coefficients);
      const offset = (blockY * blocksWide + blockX) * 64;
      zeroCount += jpegQuantizeBlock(coefficients, table, levels, offset);
    }
  }
  return {
    levels: levels,
    blocksWide: blocksWide,
    blocksHigh: blocksHigh,
    sampling: sampling,
    tableId: tableId, // 0 用亮度的表，1 用色度的表
    zeroCount: zeroCount
  };
}

/**
 * 收集各步驟的統計數字，給畫面顯示。
 * @param {Object[]} components - Y、Cb、Cr 三個平面的資料
 * @returns {Object} { blockCount, sampleKeptPercent, zeroPercent }
 */
function jpegCollectStats(components) {
  let sampleCount = 0;
  let zeroCount = 0;
  for (let c = 0; c < components.length; c += 1) {
    sampleCount += components[c].levels.length;
    zeroCount += components[c].zeroCount;
  }
  return {
    blockCount: sampleCount / 64,
    // 色度縮減後，剩下的數值占原本 RGB 的百分比
    sampleKeptPercent: (components[0].levels.length + components[1].levels.length * 2) /
                       (components[0].levels.length * 3) * 100,
    zeroPercent: (zeroCount / sampleCount) * 100
  };
}

/* ---------- 把係數變成符號 ---------- */

/**
 * 依照檔案規定的順序走過所有方塊，把每個方塊變成一串符號。
 * 第一趟拿來計數，第二趟拿來寫檔，兩趟共用同一份走訪邏輯。
 * @param {Object[]} components - Y、Cb、Cr 三個平面的資料
 * @param {Object} layout - 方塊的排列方式，由 jpegCreateLayout 建立
 * @param {function} emit - 每產生一個符號就呼叫 emit(表格編號, 符號, 額外位元的值, 額外位元數)
 */
function jpegScanComponents(components, layout, emit) {
  const previousDc = [0, 0, 0];
  for (let mcuY = 0; mcuY < layout.mcuRows; mcuY += 1) {
    for (let mcuX = 0; mcuX < layout.mcuColumns; mcuX += 1) {
      for (let c = 0; c < components.length; c += 1) {
        const component = components[c];
        const sampling = component.sampling;
        for (let v = 0; v < sampling; v += 1) {
          for (let h = 0; h < sampling; h += 1) {
            const blockIndex = (mcuY * sampling + v) * component.blocksWide +
                               (mcuX * sampling + h);
            previousDc[c] = jpegEmitBlock(component.levels, blockIndex * 64,
              previousDc[c], component.tableId * 2, emit);
          }
        }
      }
    }
  }
}

/**
 * 把一個量化後的方塊轉成符號。
 * @param {Int16Array} levels - 整個平面的量化係數
 * @param {number} offset - 這一塊從 levels 的第幾格開始
 * @param {number} previousDc - 前一塊的平均亮度
 * @param {number} dcTableIndex - DC 使用的表格編號，AC 使用下一張
 * @param {function} emit - 每產生一個符號就呼叫 emit(表格編號, 符號, 額外位元的值, 額外位元數)
 * @returns {number} 這一塊的平均亮度，給下一塊預測用
 */
function jpegEmitBlock(levels, offset, previousDc, dcTableIndex, emit) {
  const acTableIndex = dcTableIndex + 1;

  // DC（平均亮度）用預測：只存和前一塊的差，這種做法叫 DPCM
  const difference = levels[offset] - previousDc;
  const dcBits = jpegCountBits(difference);
  emit(dcTableIndex, dcBits, jpegToExtraBits(difference, dcBits), dcBits);

  // AC（紋理）：記「前面有幾個 0」加上「這個值要幾個位元」
  let zeroRun = 0;
  for (let k = 1; k < 64; k += 1) {
    const level = levels[offset + k];
    if (level === 0) {
      zeroRun += 1;
    } else {
      while (zeroRun >= 16) {
        emit(acTableIndex, 0xf0, 0, 0); // ZRL：連續 16 個 0
        zeroRun -= 16;
      }
      const bits = jpegCountBits(level);
      emit(acTableIndex, zeroRun * 16 + bits, jpegToExtraBits(level, bits), bits);
      zeroRun = 0;
    }
  }
  if (zeroRun > 0) {
    emit(acTableIndex, 0x00, 0, 0); // EOB：後面全部都是 0
  }
  return levels[offset];
}

/**
 * 表示 value 的絕對值需要幾個位元，例如 5 需要 3 個。
 * @param {number} value - 整數
 * @returns {number} 位元數
 */
function jpegCountBits(value) {
  let magnitude = Math.abs(value);
  let bits = 0;
  while (magnitude > 0) {
    bits += 1;
    magnitude = magnitude >> 1;
  }
  return bits;
}

/**
 * 把數字換成 JPEG 的寫法。負數存成反相，例如 -5 用 3 個位元存成 010。
 * @param {number} value - 整數
 * @param {number} bits - 位元數
 * @returns {number} 要寫進檔案的值
 */
function jpegToExtraBits(value, bits) {
  if (value < 0) {
    return value + (1 << bits) - 1;
  }
  return value;
}

/* ---------- 檔頭 ---------- */

/**
 * 組出檔頭：記錄大小、量化表、霍夫曼表，解碼端才知道怎麼還原。
 * @param {Object} image - 影像 { width, height, data }，data 是 RGBA 像素
 * @param {Object[]} components - Y、Cb、Cr 三個平面的資料
 * @param {Uint8Array} lumaTable - 亮度的量化表
 * @param {Uint8Array} chromaTable - 色度的量化表
 * @param {Object[]} huffmans - 四張霍夫曼表，由 jpegBuildCodeLengths 建立
 * @returns {Uint8Array} 檔頭內容
 */
function jpegBuildHeader(image, components, lumaTable, chromaTable, huffmans) {
  const out = [];

  jpegPush(out, [0xff, 0xd8]); // SOI：檔案開始
  // APP0：說明這是 JFIF 格式的 JPEG
  jpegPush(out, [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

  // DQT：兩張量化表，用 Zigzag 順序存
  const quantTables = [lumaTable, chromaTable];
  for (let id = 0; id < 2; id += 1) {
    jpegPush(out, [0xff, 0xdb, 0, 67, id]);
    for (let k = 0; k < 64; k += 1) {
      out.push(quantTables[id][JPEG_ZIGZAG[k]]);
    }
  }

  // SOF0：影像大小與每個平面的取樣倍率
  jpegPush(out, [0xff, 0xc0, 0, 17, 8]);
  jpegPush(out, [image.height >> 8, image.height & 255, image.width >> 8, image.width & 255, 3]);
  for (let c = 0; c < 3; c += 1) {
    const sampling = components[c].sampling;
    jpegPush(out, [c + 1, sampling * 16 + sampling, components[c].tableId]);
  }

  // DHT：四張霍夫曼表。classAndId 的高 4 位是 DC(0) 或 AC(1)，低 4 位是編號
  const classAndIds = [0x00, 0x10, 0x01, 0x11];
  for (let i = 0; i < 4; i += 1) {
    const symbols = huffmans[i].symbols;
    const size = 19 + symbols.length;
    jpegPush(out, [0xff, 0xc4, size >> 8, size & 255, classAndIds[i]]);
    for (let length = 1; length <= 16; length += 1) {
      out.push(huffmans[i].counts[length]);
    }
    jpegPush(out, symbols);
  }

  // SOS：接下來就是壓縮資料
  jpegPush(out, [0xff, 0xda, 0, 12, 3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  return new Uint8Array(out);
}

/**
 * 把一串數字加到 target 的最後面。
 * @param {number[]} target - 要被加長的陣列
 * @param {number[]} values - 要加進去的數字
 */
function jpegPush(target, values) {
  for (let i = 0; i < values.length; i += 1) {
    target.push(values[i]);
  }
}

/**
 * 資料裡的 0xFF 後面補上 0x00，才不會被誤認成檔案標記。
 * @param {Uint8Array} bytes - 壓縮資料
 * @returns {Uint8Array} 補好的資料
 */
function jpegStuffBytes(bytes) {
  let extra = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0xff) {
      extra += 1;
    }
  }
  const result = new Uint8Array(bytes.length + extra);
  let to = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    result[to] = bytes[i];
    to += 1;
    if (bytes[i] === 0xff) {
      to += 1; // 新陣列預設就是 0，所以跳過即可
    }
  }
  return result;
}
