/**
 * @file bit-stream.js - 一個位元一個位元地寫入與讀取資料
 *
 * 電腦的檔案以 byte（8 個位元）為單位，但壓縮後的代碼長短不一，可能只有 3 或 5 個位元。
 * 這裡負責把長短不一的代碼接在一起，湊滿 8 個位元就存成 1 個 byte；讀取時再拆回來。
 * JPEG 的霍夫曼編碼與 H.264 的 CAVLC 都使用這個檔案。
 */

/* ---------- 寫入 ---------- */

/**
 * 建立空的寫入器。
 * @returns {Object} 寫入器，記錄已經寫好的 byte 與還沒湊滿的位元
 */
function createBitWriter() {
  return {
    bytes: new Uint8Array(4096), // 已經湊滿的 byte
    length: 0,                   // bytes 裡實際用了幾個
    current: 0,                  // 還沒湊滿的位元
    bitCount: 0                  // current 裡目前有幾個位元（0 到 7）
  };
}

/**
 * 把一個完整的 byte 放進陣列，空間不夠時把陣列加倍。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} value - 0 到 255 的數字
 */
function bitWriterPushByte(writer, value) {
  if (writer.length === writer.bytes.length) {
    const bigger = new Uint8Array(writer.bytes.length * 2);
    bigger.set(writer.bytes);
    writer.bytes = bigger;
  }
  writer.bytes[writer.length] = value;
  writer.length += 1;
}

/**
 * 寫入 value 的最低 count 個位元，從高位開始寫。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} value - 要寫的數字
 * @param {number} count - 要寫幾個位元，最多 32
 */
function bitWriterPut(writer, value, count) {
  let remaining = count;
  while (remaining > 0) {
    // 這一輪能塞進目前這個 byte 的位元數
    let take = 8 - writer.bitCount;
    if (take > remaining) {
      take = remaining;
    }
    // 取出 value 中「接下來要寫」的 take 個位元
    const piece = (value >>> (remaining - take)) & ((1 << take) - 1);
    writer.current = (writer.current << take) | piece;
    writer.bitCount += take;
    remaining -= take;

    if (writer.bitCount === 8) {
      bitWriterPushByte(writer, writer.current);
      writer.current = 0;
      writer.bitCount = 0;
    }
  }
}

/**
 * 把最後一個 byte 補滿。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} fillBit - 用來補滿的位元，0 或 1
 */
function bitWriterAlign(writer, fillBit) {
  while (writer.bitCount !== 0) {
    bitWriterPut(writer, fillBit, 1);
  }
}

/**
 * 取出寫好的資料。呼叫前要先用 bitWriterAlign 補滿。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @returns {Uint8Array} 寫好的資料
 */
function bitWriterFinish(writer) {
  return writer.bytes.slice(0, writer.length);
}

/* ---------- 讀取 ---------- */

/**
 * 建立讀取器，從第一個位元開始讀。
 * @param {Uint8Array} bytes - 要讀取的資料
 * @returns {Object} 讀取器，position 是目前讀到第幾個位元
 */
function createBitReader(bytes) {
  return {
    bytes: bytes,
    position: 0,
    bitLength: bytes.length * 8
  };
}

/**
 * 偷看接下來的 16 個位元，但不往前移動。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @returns {number} 16 個位元組成的整數
 */
function bitReaderPeek16(reader) {
  const byteIndex = reader.position >> 3;
  const bitOffset = reader.position & 7;
  // 超出範圍時 bytes[i] 是 undefined，經過 | 0 會變成 0
  const first = reader.bytes[byteIndex] | 0;
  const second = reader.bytes[byteIndex + 1] | 0;
  const third = reader.bytes[byteIndex + 2] | 0;
  const joined = (first << 16) | (second << 8) | third;
  return (joined >> (8 - bitOffset)) & 0xffff;
}

/**
 * 讀出 count 個位元。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number} count - 要讀幾個位元，最多 32
 * @returns {number} 組成的整數，不帶負號
 */
function bitReaderGet(reader, count) {
  let value = 0;
  let remaining = count;
  while (remaining > 0) {
    let take = 16;
    if (take > remaining) {
      take = remaining;
    }
    const piece = bitReaderPeek16(reader) >> (16 - take);
    // 用乘法而不用 <<，避免 32 位元時變成負數
    value = value * Math.pow(2, take) + piece;
    reader.position += take;
    remaining -= take;
  }
  return value;
}

/**
 * 跳過 count 個位元。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number} count - 要跳過幾個位元
 */
function bitReaderSkip(reader, count) {
  reader.position += count;
}

/**
 * 檢查是不是已經讀超過資料的結尾。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @returns {boolean} 超過時是 true
 */
function bitReaderIsPastEnd(reader) {
  return reader.position > reader.bitLength;
}
