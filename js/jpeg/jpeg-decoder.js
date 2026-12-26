/**
 * @file jpeg-decoder.js - JPEG 解壓縮的主流程：.jpg 檔案變回像素
 *
 * 流程：讀檔頭 -> 霍夫曼解碼 -> 反量化 -> 反 DCT -> 合回 RGB。
 * 可以解開大部分的 Baseline JPEG（灰階或彩色），不支援漸進式（Progressive）與 CMYK。
 */

/* ---------- 主流程 ---------- */

/**
 * 解開一個 .jpg 檔。
 * @param {Uint8Array} bytes - 檔案內容
 * @returns {Object} { width, height, data }，data 是 RGBA 像素
 */
function jpegDecode(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("這不是 JPEG 檔案。");
  }
  const state = {
    quantTables: [],     // 編號 -> 量化表
    dcTables: [],        // 編號 -> DC 霍夫曼查詢表
    acTables: [],        // 編號 -> AC 霍夫曼查詢表
    frame: null,         // 影像大小與各平面資訊
    restartInterval: 0   // 每隔幾個 MCU 重新開始一次，0 代表沒有
  };

  let position = 2;
  while (position < bytes.length) {
    // 找下一個標記：0xFF 後面接一個不是 0xFF 的值
    if (bytes[position] !== 0xff) {
      throw new Error("JPEG 檔頭格式不正確。");
    }
    while (bytes[position] === 0xff) {
      position += 1;
    }
    const marker = bytes[position];
    position += 1;
    if (marker === 0xd9) {
      break; // EOI：檔案結束
    }

    const segmentLength = bytes[position] * 256 + bytes[position + 1];
    const segmentStart = position + 2;
    const segmentEnd = position + segmentLength;

    if (marker === 0xdb) {
      jpegReadQuantTables(bytes, segmentStart, segmentEnd, state);
    } else if (marker === 0xc4) {
      jpegReadHuffmanTables(bytes, segmentStart, segmentEnd, state);
    } else if (marker === 0xc0 || marker === 0xc1) {
      state.frame = jpegReadFrameHeader(bytes, segmentStart);
    } else if (marker === 0xdd) {
      state.restartInterval = bytes[segmentStart] * 256 + bytes[segmentStart + 1];
    } else if (marker === 0xc2) {
      throw new Error("這是 Progressive（漸進式）JPEG，本網站只能解開 Baseline JPEG。");
    } else if (marker === 0xda) {
      jpegReadScanHeader(bytes, segmentStart, state);
      jpegDecodeScan(bytes, segmentEnd, state);
      return jpegBuildImage(state);
    }
    // 其他標記（例如拍攝資訊）用不到，直接跳過
    position = segmentEnd;
  }
  throw new Error("JPEG 檔案不完整，找不到影像資料。");
}

/**
 * 把三個平面合成 RGBA 影像。
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 * @returns {Object} { width, height, data }
 */
function jpegBuildImage(state) {
  const frame = state.frame;
  return {
    width: frame.width,
    height: frame.height,
    data: jpegPlanesToRgba(frame.components, frame.width, frame.height,
      frame.maxHorizontal, frame.maxVertical)
  };
}

/* ---------- 讀取檔頭 ---------- */

/**
 * DQT：讀量化表。檔案裡是 Zigzag 順序，要放回原本位置。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 這一段從第幾個 byte 開始
 * @param {number} end - 這一段到第幾個 byte 結束
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 */
function jpegReadQuantTables(bytes, start, end, state) {
  let position = start;
  while (position < end) {
    const precision = bytes[position] >> 4; // 0：每個值 1 byte，1：每個值 2 bytes
    const id = bytes[position] & 15;
    position += 1;
    const table = new Uint16Array(64);
    for (let k = 0; k < 64; k += 1) {
      if (precision === 0) {
        table[JPEG_ZIGZAG[k]] = bytes[position];
        position += 1;
      } else {
        table[JPEG_ZIGZAG[k]] = bytes[position] * 256 + bytes[position + 1];
        position += 2;
      }
    }
    state.quantTables[id] = table;
  }
}

/**
 * DHT：讀霍夫曼表，轉成查詢表。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 這一段從第幾個 byte 開始
 * @param {number} end - 這一段到第幾個 byte 結束
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 */
function jpegReadHuffmanTables(bytes, start, end, state) {
  let position = start;
  while (position < end) {
    const isAc = (bytes[position] >> 4) === 1;
    const id = bytes[position] & 15;
    position += 1;
    const counts = [0];
    let total = 0;
    for (let length = 1; length <= 16; length += 1) {
      counts.push(bytes[position]);
      total += bytes[position];
      position += 1;
    }
    const symbols = bytes.slice(position, position + total);
    position += total;
    const lookup = jpegCreateDecodeTable({ counts: counts, symbols: symbols });
    if (isAc) {
      state.acTables[id] = lookup;
    } else {
      state.dcTables[id] = lookup;
    }
  }
}

/**
 * SOF0：讀影像大小，並準備好每個平面的記憶體。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 這一段從第幾個 byte 開始
 * @returns {Object} 影像大小、各平面資訊與 MCU 數量
 */
function jpegReadFrameHeader(bytes, start) {
  const precision = bytes[start];
  const height = bytes[start + 1] * 256 + bytes[start + 2];
  const width = bytes[start + 3] * 256 + bytes[start + 4];
  const componentCount = bytes[start + 5];
  if (precision !== 8 || width === 0 || height === 0) {
    throw new Error("不支援這種 JPEG 的位元深度或大小。");
  }
  if (componentCount !== 1 && componentCount !== 3) {
    throw new Error("只支援灰階或彩色 JPEG，不支援 CMYK。");
  }

  const components = [];
  let maxHorizontal = 1;
  let maxVertical = 1;
  for (let c = 0; c < componentCount; c += 1) {
    const at = start + 6 + c * 3;
    const component = {
      id: bytes[at],
      horizontal: bytes[at + 1] >> 4,
      vertical: bytes[at + 1] & 15,
      quantId: bytes[at + 2],
      dcId: 0,
      acId: 0
    };
    if (componentCount === 1) {
      component.horizontal = 1; // 灰階只有一個平面，不需要取樣倍率
      component.vertical = 1;
    }
    maxHorizontal = Math.max(maxHorizontal, component.horizontal);
    maxVertical = Math.max(maxVertical, component.vertical);
    components.push(component);
  }

  const mcuColumns = Math.ceil(width / (8 * maxHorizontal));
  const mcuRows = Math.ceil(height / (8 * maxVertical));
  for (let c = 0; c < componentCount; c += 1) {
    const component = components[c];
    component.stride = mcuColumns * component.horizontal * 8;
    component.plane = new Uint8Array(component.stride * mcuRows * component.vertical * 8);
  }
  return {
    width: width,
    height: height,
    components: components,
    maxHorizontal: maxHorizontal,
    maxVertical: maxVertical,
    mcuColumns: mcuColumns,
    mcuRows: mcuRows
  };
}

/**
 * SOS：讀出每個平面要用哪一張霍夫曼表，並確認需要的表格都有。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 這一段從第幾個 byte 開始
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 */
function jpegReadScanHeader(bytes, start, state) {
  if (state.frame === null) {
    throw new Error("JPEG 檔案缺少影像大小資訊。");
  }
  const count = bytes[start];
  if (count !== state.frame.components.length) {
    throw new Error("不支援把各顏色分開存放的 JPEG。");
  }
  for (let i = 0; i < count; i += 1) {
    const id = bytes[start + 1 + i * 2];
    const tables = bytes[start + 2 + i * 2];
    for (let c = 0; c < count; c += 1) {
      if (state.frame.components[c].id === id) {
        state.frame.components[c].dcId = tables >> 4;
        state.frame.components[c].acId = tables & 15;
      }
    }
  }
  for (let c = 0; c < count; c += 1) {
    const component = state.frame.components[c];
    if (state.quantTables[component.quantId] === undefined ||
        state.dcTables[component.dcId] === undefined ||
        state.acTables[component.acId] === undefined) {
      throw new Error("JPEG 檔案缺少量化表或霍夫曼表。");
    }
  }
}

/* ---------- 還原方塊 ---------- */

/**
 * 解開所有 MCU，結果直接寫進每個平面。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 壓縮資料從第幾個 byte 開始
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 */
function jpegDecodeScan(bytes, start, state) {
  const frame = state.frame;
  const segments = jpegSplitScan(bytes, start);
  const levels = new Int32Array(64);
  const coefficients = new Float64Array(64);
  const pixels = new Float64Array(64);
  const previousDc = [0, 0, 0];

  let segmentIndex = 0;
  let reader = createBitReader(segments[0]);
  const mcuCount = frame.mcuColumns * frame.mcuRows;

  for (let mcu = 0; mcu < mcuCount; mcu += 1) {
    if (state.restartInterval > 0 && mcu > 0 && mcu % state.restartInterval === 0) {
      segmentIndex += 1;
      if (segmentIndex >= segments.length) {
        throw new Error("JPEG 資料不完整。");
      }
      reader = createBitReader(segments[segmentIndex]);
      previousDc.fill(0);
    }
    const mcuX = mcu % frame.mcuColumns;
    const mcuY = Math.floor(mcu / frame.mcuColumns);

    for (let c = 0; c < frame.components.length; c += 1) {
      const component = frame.components[c];
      for (let v = 0; v < component.vertical; v += 1) {
        for (let h = 0; h < component.horizontal; h += 1) {
          jpegReadBlock(reader, state, component, levels, previousDc[c]);
          previousDc[c] = levels[0];
          jpegDequantizeBlock(levels, 0, state.quantTables[component.quantId], coefficients);
          jpegInverseDct(coefficients, pixels);

          const left = (mcuX * component.horizontal + h) * 8;
          const top = (mcuY * component.vertical + v) * 8;
          jpegStoreBlock(pixels, component, left, top);
        }
      }
    }
  }
  if (bitReaderIsPastEnd(reader)) {
    throw new Error("JPEG 資料不完整。");
  }
}

/**
 * 讀出一個方塊的 64 個量化後係數（Zigzag 順序）。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Object} state - 解碼時記錄的表格與影像資訊，格式見 jpegDecode
 * @param {Object} component - 一個平面的資料與取樣倍率
 * @param {Int32Array} levels - 存放 64 個係數的陣列
 * @param {number} previousDc - 前一塊的平均亮度
 */
function jpegReadBlock(reader, state, component, levels, previousDc) {
  levels.fill(0);
  const dcBits = jpegReadSymbol(reader, state.dcTables[component.dcId]);
  // 解碼端也知道前一塊的 DC，加上差值就能還原
  levels[0] = previousDc + jpegReadExtraBits(reader, dcBits);

  let k = 1;
  while (k < 64) {
    const symbol = jpegReadSymbol(reader, state.acTables[component.acId]);
    const zeroRun = symbol >> 4;
    const bits = symbol & 15;
    if (bits === 0) {
      if (zeroRun !== 15) {
        break; // EOB：剩下的都是 0
      }
      k += 16; // ZRL：跳過 16 個 0
    } else {
      k += zeroRun;
      if (k > 63) {
        throw new Error("JPEG 資料損壞：係數位置超出範圍。");
      }
      levels[k] = jpegReadExtraBits(reader, bits);
      k += 1;
    }
  }
}

/**
 * jpegToExtraBits 的反向：第一個位元是 0 代表負數。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number} bits - 位元數
 * @returns {number} 還原的整數
 */
function jpegReadExtraBits(reader, bits) {
  if (bits === 0) {
    return 0;
  }
  const value = bitReaderGet(reader, bits);
  if (value < (1 << (bits - 1))) {
    return value - (1 << bits) + 1;
  }
  return value;
}

/**
 * 把還原的 8x8 像素（加回 128）放進平面。
 * @param {Float64Array} pixels - 反 DCT 的結果
 * @param {Object} component - 一個平面的資料與取樣倍率
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 */
function jpegStoreBlock(pixels, component, left, top) {
  for (let y = 0; y < 8; y += 1) {
    const row = (top + y) * component.stride + left;
    for (let x = 0; x < 8; x += 1) {
      component.plane[row + x] = clampToByte(pixels[y * 8 + x] + 128);
    }
  }
}

/**
 * 取出壓縮資料：移除 0xFF 後面補的 0x00，並在重新開始標記（RST）的地方切開。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 壓縮資料從第幾個 byte 開始
 * @returns {Uint8Array[]} 切開後的資料，沒有 RST 時只有一段
 */
function jpegSplitScan(bytes, start) {
  const segments = [];
  let buffer = new Uint8Array(bytes.length - start);
  let length = 0;
  let position = start;
  while (position < bytes.length) {
    const value = bytes[position];
    if (value !== 0xff) {
      buffer[length] = value;
      length += 1;
      position += 1;
    } else {
      const next = bytes[position + 1];
      if (next === 0x00) {
        buffer[length] = 0xff;
        length += 1;
        position += 2;
      } else if (next >= 0xd0 && next <= 0xd7) {
        segments.push(buffer.slice(0, length));
        length = 0;
        position += 2;
      } else if (next === 0xff) {
        position += 1; // 多餘的填充
      } else {
        break; // 遇到其他標記，壓縮資料到此為止
      }
    }
  }
  segments.push(buffer.slice(0, length));
  return segments;
}
