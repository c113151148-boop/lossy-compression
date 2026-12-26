/**
 * @file h264-entropy.js - H.264 的熵編碼：把數字寫成位元
 *
 * Exp-Golomb：存一般的數字，例如區塊種類與移動向量，數字越小代碼越短。
 * CAVLC：存量化後的係數。它利用三個特性：後面大多是 0、最後幾個常是 ±1、
 * 鄰居的非零個數差不多，所以依照鄰居挑選最省的代碼表。
 * 每個寫入函式都有對應的讀取函式，兩邊的順序相同。
 */

/* ---------- Exp-Golomb：存一般的數字 ---------- */

/**
 * 寫入不帶負號的數字：0 -> 1，1 -> 010，2 -> 011，3 -> 00100。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} value - 0 以上的整數
 */
function h264WriteUnsigned(writer, value) {
  const number = value + 1;
  const bits = 32 - Math.clz32(number);
  bitWriterPut(writer, 0, bits - 1);  // 前面補 0，告訴解碼端有多長
  bitWriterPut(writer, number, bits);
}

/**
 * 讀出不帶負號的數字。先數前面有幾個 0，就知道後面還有幾個位元。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @returns {number} 0 以上的整數
 */
function h264ReadUnsigned(reader) {
  let zeros = 0;
  while (bitReaderGet(reader, 1) === 0) {
    zeros += 1;
    if (zeros > 31) {
      throw new Error("H.264 資料損壞：數字代碼太長。");
    }
  }
  return Math.pow(2, zeros) - 1 + bitReaderGet(reader, zeros);
}

/**
 * 把帶正負號的數字換成編號：0、1、-1、2、-2 依序對應到 0、1、2、3、4。
 * @param {number} value - 整數
 * @returns {number} 編號
 */
function h264SignedToUnsigned(value) {
  if (value > 0) {
    return value * 2 - 1;
  }
  return -value * 2;
}

/**
 * 寫入帶正負號的數字。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} value - 整數
 */
function h264WriteSigned(writer, value) {
  h264WriteUnsigned(writer, h264SignedToUnsigned(value));
}

/**
 * 讀出帶正負號的數字。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @returns {number} 整數
 */
function h264ReadSigned(reader) {
  const code = h264ReadUnsigned(reader);
  if (code % 2 === 1) {
    return (code + 1) / 2;
  }
  if (code === 0) {
    return 0;
  }
  return -code / 2;
}

/**
 * 存一個帶正負號的數字需要幾個位元，移動搜尋用來估計代價。
 * @param {number} value - 整數
 * @returns {number} 位元數
 */
function h264SignedBits(value) {
  const number = h264SignedToUnsigned(value) + 1;
  return 2 * (32 - Math.clz32(number)) - 1;
}

/* ---------- CAVLC：存量化後的係數 ---------- */

/**
 * 依鄰居的非零個數決定用哪張 coeff_token 表。
 * @param {number} context - 鄰居的平均非零個數
 * @returns {number} 表格編號，0 到 3
 */
function h264ChooseTokenTable(context) {
  if (context < 2) {
    return 0;
  }
  if (context < 4) {
    return 1;
  }
  if (context < 8) {
    return 2;
  }
  return 3;
}

/** 正在處理的小塊：非零係數的值，以及每個係數前面有幾個 0。 */
const h264NonZeroLevels = new Int32Array(16);
const h264ZeroRuns = new Int32Array(16);

/**
 * 依照剛處理的係數，決定下一個係數的代碼長度。
 * @param {number} suffixLength - 目前的代碼長度
 * @param {number} level - 剛處理的係數
 * @returns {number} 下一個係數使用的代碼長度
 */
function h264NextSuffixLength(suffixLength, level) {
  let next = suffixLength;
  if (next === 0) {
    next = 1;
  }
  if (Math.abs(level) > (3 << (next - 1)) && next < 6) {
    next += 1;
  }
  return next;
}

/**
 * 用 CAVLC 寫出一個小塊的係數。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} offset - 從 levels 的第幾格開始
 * @param {number} count - 這個小塊有幾個係數
 * @param {number} context - 鄰居的平均非零個數；-1 代表這是色度 DC
 * @returns {number} 非零係數的個數
 */
function h264WriteCoefficients(writer, levels, offset, count, context) {
  // 從最高頻往回收集非零係數，以及每個係數前面有幾個 0
  let total = 0;
  let totalZeros = 0;
  let run = 0;
  for (let k = count - 1; k >= 0; k -= 1) {
    const level = levels[offset + k];
    if (level !== 0) {
      if (total > 0) {
        h264ZeroRuns[total - 1] = run;
      }
      h264NonZeroLevels[total] = level;
      total += 1;
      run = 0;
    } else if (total > 0) {
      run += 1;
      totalZeros += 1;
    }
  }

  // 結尾連續的 ±1 最多算 3 個，這些只需要存正負號
  let trailingOnes = 0;
  while (trailingOnes < total && trailingOnes < 3 &&
         Math.abs(h264NonZeroLevels[trailingOnes]) === 1) {
    trailingOnes += 1;
  }

  // 1. 非零個數與結尾 ±1 的個數
  const tokenIndex = total * 4 + trailingOnes;
  if (context === -1) {
    bitWriterPut(writer, H264_CHROMA_TOKEN_CODE[tokenIndex], H264_CHROMA_TOKEN_LENGTH[tokenIndex]);
  } else {
    const table = h264ChooseTokenTable(context);
    bitWriterPut(writer, H264_COEFF_TOKEN_CODE[table][tokenIndex],
      H264_COEFF_TOKEN_LENGTH[table][tokenIndex]);
  }
  if (total === 0) {
    return 0;
  }

  // 2. 每個非零係數的值
  for (let i = 0; i < trailingOnes; i += 1) {
    if (h264NonZeroLevels[i] < 0) {
      bitWriterPut(writer, 1, 1);
    } else {
      bitWriterPut(writer, 0, 1);
    }
  }
  h264WriteLevels(writer, total, trailingOnes);

  // 3. 一共夾了幾個 0
  if (total < count) {
    if (context === -1) {
      bitWriterPut(writer, H264_CHROMA_ZEROS_CODE[total - 1][totalZeros],
        H264_CHROMA_ZEROS_LENGTH[total - 1][totalZeros]);
    } else {
      bitWriterPut(writer, H264_TOTAL_ZEROS_CODE[total - 1][totalZeros],
        H264_TOTAL_ZEROS_LENGTH[total - 1][totalZeros]);
    }
  }

  // 4. 每個係數前面各有幾個 0
  let zerosLeft = totalZeros;
  for (let i = 0; i < total - 1 && zerosLeft > 0; i += 1) {
    const table = Math.min(zerosLeft, 7) - 1;
    bitWriterPut(writer, H264_RUN_CODE[table][h264ZeroRuns[i]],
      H264_RUN_LENGTH[table][h264ZeroRuns[i]]);
    zerosLeft -= h264ZeroRuns[i];
  }
  return total;
}

/**
 * 寫出非零係數的值。代碼長度會隨著遇到的數值變大而增加，
 * 讓接下來的大數字也能用較短的代碼。
 * @param {Object} writer - 位元寫入器，由 createBitWriter 建立
 * @param {number} total - 非零係數的個數
 * @param {number} trailingOnes - 結尾 ±1 的個數，已經另外寫好
 */
function h264WriteLevels(writer, total, trailingOnes) {
  let suffixLength = 0;
  if (total > 10 && trailingOnes < 3) {
    suffixLength = 1;
  }
  for (let i = trailingOnes; i < total; i += 1) {
    const level = h264NonZeroLevels[i];
    let code;
    if (level > 0) {
      code = 2 * level - 2;
    } else {
      code = -2 * level - 1;
    }
    if (i === trailingOnes && trailingOnes < 3) {
      code -= 2; // 這個係數不可能是 ±1，代碼可以往前移
    }

    if (suffixLength === 0 && code < 14) {
      bitWriterPut(writer, 1, code + 1);
    } else if (suffixLength === 0 && code < 30) {
      bitWriterPut(writer, 1, 15);
      bitWriterPut(writer, code - 14, 4);
    } else if (suffixLength === 0) {
      bitWriterPut(writer, 1, 16);
      bitWriterPut(writer, code - 30, 12);
    } else if (code < (15 << suffixLength)) {
      bitWriterPut(writer, 1, (code >> suffixLength) + 1);
      bitWriterPut(writer, code & ((1 << suffixLength) - 1), suffixLength);
    } else {
      bitWriterPut(writer, 1, 16);
      bitWriterPut(writer, code - (15 << suffixLength), 12);
    }
    suffixLength = h264NextSuffixLength(suffixLength, level);
  }
}

/**
 * h264WriteCoefficients 的反向。levels 要先清成 0。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} offset - 從 levels 的第幾格開始放
 * @param {number} count - 這個小塊有幾個係數
 * @param {number} context - 鄰居的平均非零個數；-1 代表這是色度 DC
 * @returns {number} 非零係數的個數
 */
function h264ReadCoefficients(reader, levels, offset, count, context) {
  let tokenIndex;
  if (context === -1) {
    tokenIndex = h264ReadFromTable(reader, H264_CHROMA_TOKEN_CODE, H264_CHROMA_TOKEN_LENGTH);
  } else {
    const table = h264ChooseTokenTable(context);
    tokenIndex = h264ReadFromTable(reader, H264_COEFF_TOKEN_CODE[table],
      H264_COEFF_TOKEN_LENGTH[table]);
  }
  const total = tokenIndex >> 2;
  const trailingOnes = tokenIndex & 3;
  if (total === 0) {
    return 0;
  }
  if (total > count) {
    throw new Error("H.264 資料損壞：係數太多。");
  }

  for (let i = 0; i < trailingOnes; i += 1) {
    h264NonZeroLevels[i] = 1;
    if (bitReaderGet(reader, 1) === 1) {
      h264NonZeroLevels[i] = -1;
    }
  }
  h264ReadLevels(reader, total, trailingOnes);

  let zerosLeft = 0;
  if (total < count) {
    if (context === -1) {
      zerosLeft = h264ReadFromTable(reader, H264_CHROMA_ZEROS_CODE[total - 1],
        H264_CHROMA_ZEROS_LENGTH[total - 1]);
    } else {
      zerosLeft = h264ReadFromTable(reader, H264_TOTAL_ZEROS_CODE[total - 1],
        H264_TOTAL_ZEROS_LENGTH[total - 1]);
    }
  }

  // 從最後一個非零係數的位置往回放
  let position = total + zerosLeft - 1;
  for (let i = 0; i < total; i += 1) {
    if (position < 0 || position >= count) {
      throw new Error("H.264 資料損壞：係數位置超出範圍。");
    }
    levels[offset + position] = h264NonZeroLevels[i];
    let run = 0;
    if (zerosLeft > 0 && i < total - 1) {
      const table = Math.min(zerosLeft, 7) - 1;
      run = h264ReadFromTable(reader, H264_RUN_CODE[table], H264_RUN_LENGTH[table]);
      zerosLeft -= run;
    }
    position -= run + 1;
  }
  return total;
}

/**
 * h264WriteLevels 的反向，結果放在 h264NonZeroLevels。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number} total - 非零係數的個數
 * @param {number} trailingOnes - 結尾 ±1 的個數，已經另外讀好
 */
function h264ReadLevels(reader, total, trailingOnes) {
  let suffixLength = 0;
  if (total > 10 && trailingOnes < 3) {
    suffixLength = 1;
  }
  for (let i = trailingOnes; i < total; i += 1) {
    let prefix = 0;
    while (bitReaderGet(reader, 1) === 0) {
      prefix += 1;
      if (prefix > 15) {
        throw new Error("H.264 資料損壞：係數代碼太長。");
      }
    }
    let code = prefix << suffixLength;
    if (suffixLength === 0 && prefix === 14) {
      code += bitReaderGet(reader, 4);
    } else if (prefix === 15) {
      code += bitReaderGet(reader, 12);
      if (suffixLength === 0) {
        code += 15;
      }
    } else if (suffixLength > 0) {
      code += bitReaderGet(reader, suffixLength);
    }
    if (i === trailingOnes && trailingOnes < 3) {
      code += 2;
    }

    let level;
    if (code % 2 === 0) {
      level = (code + 2) / 2;
    } else {
      level = -(code + 1) / 2;
    }
    h264NonZeroLevels[i] = level;
    suffixLength = h264NextSuffixLength(suffixLength, level);
  }
}

/**
 * 在表格中找出「開頭與接下來的位元相同」的那一項。
 * @param {Object} reader - 位元讀取器，由 createBitReader 建立
 * @param {number[]} codes - 每一項的代碼
 * @param {number[]} lengths - 每一項的代碼有幾個位元
 * @returns {number} 找到的索引
 */
function h264ReadFromTable(reader, codes, lengths) {
  const peeked = bitReaderPeek16(reader);
  for (let i = 0; i < codes.length; i += 1) {
    const length = lengths[i];
    if (length > 0 && (peeked >> (16 - length)) === codes[i]) {
      bitReaderSkip(reader, length);
      return i;
    }
  }
  throw new Error("H.264 資料損壞：找不到對應的代碼。");
}

/* ---------- 係數的存放順序 ---------- */

/**
 * 依標準規定的順序走過所有係數區塊。
 * 順序只寫在這裡一次，編碼端與解碼端就不會不一致。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {function} coder - 寫入或讀取的函式，格式是 coder(levels, offset, count, context)，並回傳非零個數
 */
function h264CodeResidual(picture, mb, mbX, mbY, coder) {
  const lumaPattern = mb.codedBlockPattern & 15;  // 4 個 8x8 亮度區域
  const chromaPattern = mb.codedBlockPattern >> 4; // 0 沒有，1 只有 DC，2 DC 與 AC
  const lumaStride = picture.mbColumns * 4;
  const chromaStride = picture.mbColumns * 2;

  if (mb.type === H264_MB_INTRA16) {
    const context = h264NeighborContext(picture.lumaTotals, lumaStride, mbX * 4, mbY * 4);
    coder(mb.lumaDcLevels, 0, 16, context);
  }

  for (let block = 0; block < 16; block += 1) {
    const x = mbX * 4 + H264_BLOCK_X[block];
    const y = mbY * 4 + H264_BLOCK_Y[block];
    let total = 0;
    if ((lumaPattern & (1 << (block >> 2))) !== 0) {
      const context = h264NeighborContext(picture.lumaTotals, lumaStride, x, y);
      if (mb.type === H264_MB_INTRA16) {
        total = coder(mb.lumaLevels, block * 16 + 1, 15, context); // DC 已另外處理
      } else {
        total = coder(mb.lumaLevels, block * 16, 16, context);
      }
    }
    picture.lumaTotals[y * lumaStride + x] = total;
  }

  if (chromaPattern > 0) {
    coder(mb.chromaDcLevels, 0, 4, -1);
    coder(mb.chromaDcLevels, 4, 4, -1);
  }
  for (let block = 0; block < 8; block += 1) {
    let totals = picture.uTotals;
    if (block >= 4) {
      totals = picture.vTotals;
    }
    const x = mbX * 2 + (block % 2);
    const y = mbY * 2 + (Math.floor(block / 2) % 2);
    let total = 0;
    if (chromaPattern === 2) {
      const context = h264NeighborContext(totals, chromaStride, x, y);
      total = coder(mb.chromaAcLevels, block * 16 + 1, 15, context);
    }
    totals[y * chromaStride + x] = total;
  }
}

/**
 * 算出左邊與上面小塊的非零個數平均，用來挑代碼表。
 * @param {Uint8Array} totals - 每個小塊的非零個數
 * @param {number} stride - 一列有幾個小塊
 * @param {number} x - 小塊在第幾行
 * @param {number} y - 小塊在第幾列
 * @returns {number} 平均值
 */
function h264NeighborContext(totals, stride, x, y) {
  const hasLeft = x > 0;
  const hasTop = y > 0;
  if (hasLeft && hasTop) {
    return (totals[y * stride + x - 1] + totals[(y - 1) * stride + x] + 1) >> 1;
  }
  if (hasLeft) {
    return totals[y * stride + x - 1];
  }
  if (hasTop) {
    return totals[(y - 1) * stride + x];
  }
  return 0;
}
