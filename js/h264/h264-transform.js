/**
 * @file h264-transform.js - 整數 DCT、量化、還原與去方塊濾波
 *
 * 殘差（原始減預測）先做 4x4 整數 DCT，再量化。還原時反過來走，最後加上預測。
 * 編碼器也會還原一次，讓下一幀參考「觀眾會看到的畫面」，兩邊才不會越差越多。
 * 整張畫面還原後，去方塊濾波會抹平方塊邊界的假線條。
 */

/* ---------- 4x4 整數 DCT ---------- */

/**
 * 正向 4x4 整數 DCT，先處理每一列，再處理每一行。
 * @param {Int32Array} block - 16 個殘差，直接改寫成係數
 */
function h264ForwardTransform(block) {
  // 先處理每一列，再處理每一行，兩次的算法一樣
  for (let i = 0; i < 4; i += 1) {
    h264ForwardLine(block, i * 4, 1);
  }
  for (let i = 0; i < 4; i += 1) {
    h264ForwardLine(block, i, 4);
  }
}

/**
 * 對 4 個數字做正向轉換，只用加、減和乘 2。
 * @param {Int32Array} block - 4x4 小塊，直接改寫
 * @param {number} start - 第一個數字的位置
 * @param {number} step - 走到下一個數字要加多少：1 是一列，4 是一行
 */
function h264ForwardLine(block, start, step) {
  const a = block[start];
  const b = block[start + step];
  const c = block[start + step * 2];
  const d = block[start + step * 3];
  const outerSum = a + d;
  const innerSum = b + c;
  const outerDifference = a - d;
  const innerDifference = b - c;
  block[start] = outerSum + innerSum;
  block[start + step] = 2 * outerDifference + innerDifference;
  block[start + step * 2] = outerSum - innerSum;
  block[start + step * 3] = outerDifference - 2 * innerDifference;
}

/**
 * 反向 4x4 整數 DCT。
 * @param {Int32Array} block - 16 個係數，直接改寫成還原的殘差
 */
function h264InverseTransform(block) {
  for (let i = 0; i < 4; i += 1) {
    h264InverseLine(block, i * 4, 1);
  }
  for (let i = 0; i < 4; i += 1) {
    h264InverseLine(block, i, 4);
  }
  for (let i = 0; i < 16; i += 1) {
    block[i] = (block[i] + 32) >> 6; // 除以 64 並四捨五入
  }
}

/**
 * 對 4 個數字做反向轉換。
 * @param {Int32Array} block - 4x4 小塊，直接改寫
 * @param {number} start - 第一個數字的位置
 * @param {number} step - 走到下一個數字要加多少：1 是一列，4 是一行
 */
function h264InverseLine(block, start, step) {
  const a = block[start];
  const b = block[start + step];
  const c = block[start + step * 2];
  const d = block[start + step * 3];
  const e = a + c;
  const f = a - c;
  const g = (b >> 1) - d;
  const h = b + (d >> 1);
  block[start] = e + h;
  block[start + step] = f + g;
  block[start + step * 2] = f - g;
  block[start + step * 3] = e - h;
}

/* ---------- Hadamard 轉換：把各小塊的平均值再轉換一次 ---------- */

/**
 * Hadamard 轉換：只有加減的 4x4 轉換。
 * INTRA16 模式下，16 個小塊的平均值彼此仍然很像，
 * 所以把 16 個 DC 收集起來再轉換一次，進一步集中能量。
 * @param {Int32Array} block - 16 個 DC，直接改寫
 */
function h264Hadamard4x4(block) {
  for (let i = 0; i < 4; i += 1) {
    h264HadamardLine(block, i * 4, 1);
  }
  for (let i = 0; i < 4; i += 1) {
    h264HadamardLine(block, i, 4);
  }
}

/**
 * 對 4 個數字做 Hadamard 轉換。
 * @param {Int32Array} block - 4x4 小塊，直接改寫
 * @param {number} start - 第一個數字的位置
 * @param {number} step - 走到下一個數字要加多少：1 是一列，4 是一行
 */
function h264HadamardLine(block, start, step) {
  const a = block[start];
  const b = block[start + step];
  const c = block[start + step * 2];
  const d = block[start + step * 3];
  block[start] = a + b + c + d;
  block[start + step] = a + b - c - d;
  block[start + step * 2] = a - b - c + d;
  block[start + step * 3] = a - b + c - d;
}

/**
 * 2x2 Hadamard：色度的 4 個 DC 用。
 * @param {Int32Array} values - 數字陣列，直接改寫
 * @param {number} offset - 從第幾格開始
 */
function h264Hadamard2x2(values, offset) {
  const a = values[offset];
  const b = values[offset + 1];
  const c = values[offset + 2];
  const d = values[offset + 3];
  values[offset] = a + b + c + d;
  values[offset + 1] = a - b + c - d;
  values[offset + 2] = a + b - c - d;
  values[offset + 3] = a - b - c + d;
}

/* ---------- 量化 ---------- */

/**
 * 量化一個係數：等於除以量化步階再捨去。
 * 為了避免除法，先乘上預先算好的倍數再右移。
 * @param {number} value - 係數
 * @param {number} scale - 預先算好的倍數
 * @param {number} rounding - 進位的程度，小於一半會讓接近 0 的係數更容易變成 0
 * @param {number} shift - 右移幾個位元，也就是除以 2 的幾次方
 * @returns {number} 量化後的整數
 */
function h264QuantizeValue(value, scale, rounding, shift) {
  let level = (Math.abs(value) * scale + rounding) >> shift;
  if (level > 2000) {
    level = 2000; // CAVLC 能表示的範圍有限
  }
  if (value < 0) {
    return -level;
  }
  return level;
}

/**
 * 量化 4x4 方塊，依 Zigzag 順序存進 levels。
 * @param {Int32Array} block - 16 個係數
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @param {boolean} isIntra - 是不是幀內預測，決定進位的程度
 * @param {number} firstIndex - 從第幾個係數開始；1 代表略過 DC，由別的地方處理
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} offset - 從 levels 的第幾格開始放
 * @returns {number} 非零係數的個數
 */
function h264QuantizeBlock(block, qp, isIntra, firstIndex, levels, offset) {
  const scales = H264_QUANT_SCALE[qp % 6];
  const shift = 15 + Math.floor(qp / 6);
  let rounding = Math.floor((1 << shift) / 6);
  if (isIntra) {
    rounding = Math.floor((1 << shift) / 3);
  }
  let nonZeroCount = 0;
  for (let k = firstIndex; k < 16; k += 1) {
    const position = H264_ZIGZAG[k];
    const scale = scales[H264_POSITION_CLASS[position]];
    const level = h264QuantizeValue(block[position], scale, rounding, shift);
    levels[offset + k] = level;
    if (level !== 0) {
      nonZeroCount += 1;
    }
  }
  return nonZeroCount;
}

/**
 * 量化 INTRA16 的 16 個 DC。
 * @param {Int32Array} block - 16 個 DC，一列接一列
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @param {Int32Array} levels - 存放結果的陣列
 * @returns {number} 非零係數的個數
 */
function h264QuantizeLumaDc(block, qp, levels) {
  h264Hadamard4x4(block);
  const shift = 16 + Math.floor(qp / 6);
  const rounding = Math.floor((1 << shift) / 3);
  const scale = H264_QUANT_SCALE[qp % 6][0];
  let nonZeroCount = 0;
  for (let k = 0; k < 16; k += 1) {
    const half = block[H264_ZIGZAG[k]] >> 1;
    levels[k] = h264QuantizeValue(half, scale, rounding, shift);
    if (levels[k] !== 0) {
      nonZeroCount += 1;
    }
  }
  return nonZeroCount;
}

/* ---------- 反量化 ---------- */

/**
 * 反量化 4x4 方塊，從 Zigzag 順序放回原本位置。
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} offset - 從 levels 的第幾格開始讀
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @param {number} firstIndex - 從第幾個係數開始；1 代表略過 DC
 * @param {Int32Array} block - 存放 16 個係數的陣列
 */
function h264DequantizeBlock(levels, offset, qp, firstIndex, block) {
  const scales = H264_DEQUANT_SCALE[qp % 6];
  const shift = Math.floor(qp / 6);
  for (let k = firstIndex; k < 16; k += 1) {
    const position = H264_ZIGZAG[k];
    block[position] = (levels[offset + k] * scales[H264_POSITION_CLASS[position]]) << shift;
  }
}

/**
 * 還原 INTRA16 的 16 個 DC。
 * @param {Int32Array} levels - 量化後的係數，依 Zigzag 順序排列
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @param {Int32Array} block - 存放 16 個 DC 的陣列
 */
function h264DequantizeLumaDc(levels, qp, block) {
  for (let k = 0; k < 16; k += 1) {
    block[H264_ZIGZAG[k]] = levels[k];
  }
  h264Hadamard4x4(block);
  const scale = H264_DEQUANT_SCALE[qp % 6][0];
  const step = Math.floor(qp / 6);
  for (let i = 0; i < 16; i += 1) {
    if (qp >= 12) {
      block[i] = (block[i] * scale) << (step - 2);
    } else {
      block[i] = (block[i] * scale + (1 << (1 - step))) >> (2 - step);
    }
  }
}

/* ---------- 還原像素：預測 + 殘差 ---------- */

/** 還原時的暫存區：一個 4x4 小塊的殘差，以及各小塊的 DC。 */
const h264Residual = new Int32Array(16);
const h264DcValues = new Int32Array(16);

/**
 * 把殘差加到預測上，寫進畫面的 4x4 區域。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 * @param {Int32Array} prediction - 預測的像素
 * @param {number} predictionAt - 這個小塊從 prediction 的第幾格開始
 * @param {number} predictionStride - prediction 一列有幾個像素
 * @param {Int32Array} residual - 16 個殘差
 */
function h264AddResidual(plane, stride, left, top, prediction, predictionAt, predictionStride, residual) {
  for (let y = 0; y < 4; y += 1) {
    const row = (top + y) * stride + left;
    const from = predictionAt + y * predictionStride;
    for (let x = 0; x < 4; x += 1) {
      plane[row + x] = h264Clamp(prediction[from + x] + residual[y * 4 + x]);
    }
  }
}

/**
 * 還原 INTRA4 的一個小塊。每塊還原後，下一塊才能拿它來預測。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} block - 巨集區塊裡的第幾個 4x4 小塊（0 到 15）
 * @param {Int32Array} prediction - 4x4 的預測
 */
function h264ReconstructIntra4Block(picture, mb, mbX, mbY, block, prediction) {
  h264DequantizeBlock(mb.lumaLevels, block * 16, picture.qp, 0, h264Residual);
  h264InverseTransform(h264Residual);
  h264AddResidual(picture.y, picture.width,
    mbX * 16 + H264_BLOCK_X[block] * 4, mbY * 16 + H264_BLOCK_Y[block] * 4,
    prediction, 0, 4, h264Residual);
}

/**
 * 還原 INTRA16、INTER、SKIP 的整塊亮度。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {Int32Array} prediction - 16x16 的預測
 */
function h264ReconstructLuma(picture, mb, mbX, mbY, prediction) {
  const hasSeparateDc = mb.type === H264_MB_INTRA16;
  if (hasSeparateDc) {
    h264DequantizeLumaDc(mb.lumaDcLevels, picture.qp, h264DcValues);
  }
  for (let block = 0; block < 16; block += 1) {
    const blockX = H264_BLOCK_X[block];
    const blockY = H264_BLOCK_Y[block];
    if (hasSeparateDc) {
      h264DequantizeBlock(mb.lumaLevels, block * 16, picture.qp, 1, h264Residual);
      h264Residual[0] = h264DcValues[blockY * 4 + blockX];
      h264InverseTransform(h264Residual);
    } else if ((mb.codedBlockPattern & (1 << (block >> 2))) !== 0) {
      h264DequantizeBlock(mb.lumaLevels, block * 16, picture.qp, 0, h264Residual);
      h264InverseTransform(h264Residual);
    } else {
      h264Residual.fill(0); // 沒有殘差，直接用預測
    }
    h264AddResidual(picture.y, picture.width, mbX * 16 + blockX * 4, mbY * 16 + blockY * 4,
      prediction, blockY * 64 + blockX * 4, 16, h264Residual);
  }
}

/**
 * 還原一塊 8x8 色度。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} part - 0 是 U，1 是 V
 * @param {Int32Array} prediction - 8x8 的預測
 */
function h264ReconstructChroma(picture, mb, mbX, mbY, part, prediction) {
  const qp = H264_CHROMA_QP[picture.qp];
  let plane = picture.u;
  if (part === 1) {
    plane = picture.v;
  }
  for (let i = 0; i < 4; i += 1) {
    h264DcValues[i] = mb.chromaDcLevels[part * 4 + i];
  }
  h264Hadamard2x2(h264DcValues, 0);
  const dcScale = H264_DEQUANT_SCALE[qp % 6][0];
  const shift = Math.floor(qp / 6);

  for (let block = 0; block < 4; block += 1) {
    const blockX = block % 2;
    const blockY = Math.floor(block / 2);
    h264DequantizeBlock(mb.chromaAcLevels, (part * 4 + block) * 16, qp, 1, h264Residual);
    h264Residual[0] = ((h264DcValues[block] * dcScale) << shift) >> 1;
    h264InverseTransform(h264Residual);
    h264AddResidual(plane, picture.width / 2, mbX * 8 + blockX * 4, mbY * 8 + blockY * 4,
      prediction, blockY * 32 + blockX * 4, 8, h264Residual);
  }
}

/**
 * 動態補償與 SKIP 的還原：三個平面的預測都已經在暫存區，加上殘差就完成。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {Object} mb - 巨集區塊的內容，格式見 h264CreateMacroblock
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 */
function h264FinishInter(picture, mb, mbX, mbY) {
  h264ReconstructLuma(picture, mb, mbX, mbY, h264LumaPrediction);
  h264ReconstructChroma(picture, mb, mbX, mbY, 0, h264ChromaPredictions[0]);
  h264ReconstructChroma(picture, mb, mbX, mbY, 1, h264ChromaPredictions[1]);
}

/* ---------- 去方塊濾波 ---------- */

/**
 * 對整張畫面做去方塊濾波。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 */
function h264DeblockPicture(picture) {
  for (let mbY = 0; mbY < picture.mbRows; mbY += 1) {
    for (let mbX = 0; mbX < picture.mbColumns; mbX += 1) {
      h264DeblockMacroblock(picture, mbX, mbY, true);  // 先處理直的邊界
      h264DeblockMacroblock(picture, mbX, mbY, false); // 再處理橫的邊界
    }
  }
}

/**
 * 處理一個巨集區塊的 4 條直線或 4 條橫線。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {boolean} isVerticalEdge - true 處理直的邊界，false 處理橫的邊界
 */
function h264DeblockMacroblock(picture, mbX, mbY, isVerticalEdge) {
  const lumaStride = picture.width;
  const chromaStride = picture.width / 2;
  const lumaQp = picture.qp;
  const chromaQp = H264_CHROMA_QP[picture.qp];

  for (let edge = 0; edge < 4; edge += 1) {
    const isPictureBorder = edge === 0 &&
      ((isVerticalEdge && mbX === 0) || (!isVerticalEdge && mbY === 0));
    if (!isPictureBorder) {
      for (let part = 0; part < 4; part += 1) {
        const strength = h264EdgeStrength(picture, mbX, mbY, edge, part, isVerticalEdge);
        if (strength > 0) {
          // across：跨過邊界走一步；along：沿著邊界走一步
          let start;
          let across;
          let along;
          if (isVerticalEdge) {
            start = (mbY * 16 + part * 4) * lumaStride + mbX * 16 + edge * 4;
            across = 1;
            along = lumaStride;
          } else {
            start = (mbY * 16 + edge * 4) * lumaStride + mbX * 16 + part * 4;
            across = lumaStride;
            along = 1;
          }
          h264FilterEdge(picture.y, start, across, along, 4, strength, lumaQp, true);

          // 色度長寬只有一半，所以只有第 0、2 條邊界對得上
          if (edge % 2 === 0) {
            if (isVerticalEdge) {
              start = (mbY * 8 + part * 2) * chromaStride + mbX * 8 + edge * 2;
              along = chromaStride;
            } else {
              start = (mbY * 8 + edge * 2) * chromaStride + mbX * 8 + part * 2;
              across = chromaStride;
            }
            h264FilterEdge(picture.u, start, across, along, 2, strength, chromaQp, false);
            h264FilterEdge(picture.v, start, across, along, 2, strength, chromaQp, false);
          }
        }
      }
    }
  }
}

/**
 * 決定邊界強度，越大抹得越用力：
 *   4 幀內預測的巨集區塊邊界   3 幀內預測的內部邊界
 *   2 有殘差                   1 兩側移動方向不同      0 不處理
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} edge - 巨集區塊裡的第幾條邊界（0 到 3）
 * @param {number} part - 這條邊界的第幾段（0 到 3），每段 4 個像素
 * @param {boolean} isVerticalEdge - true 處理直的邊界，false 處理橫的邊界
 * @returns {number} 0 到 4
 */
function h264EdgeStrength(picture, mbX, mbY, edge, part, isVerticalEdge) {
  const mbIndex = mbY * picture.mbColumns + mbX;
  let otherIndex = mbIndex;
  let blockX = mbX * 4 + part;
  let blockY = mbY * 4 + part;
  let otherX;
  let otherY;
  if (isVerticalEdge) {
    blockX = mbX * 4 + edge;
    otherX = blockX - 1;
    otherY = blockY;
    if (edge === 0) {
      otherIndex = mbIndex - 1;
    }
  } else {
    blockY = mbY * 4 + edge;
    otherX = blockX;
    otherY = blockY - 1;
    if (edge === 0) {
      otherIndex = mbIndex - picture.mbColumns;
    }
  }

  if (h264IsIntra(picture.mbTypes[mbIndex]) || h264IsIntra(picture.mbTypes[otherIndex])) {
    if (edge === 0) {
      return 4;
    }
    return 3;
  }
  const stride = picture.mbColumns * 4;
  if (picture.lumaTotals[blockY * stride + blockX] > 0 ||
      picture.lumaTotals[otherY * stride + otherX] > 0) {
    return 2;
  }
  // 移動向量相差 4 以上，代表差了 1 個像素以上
  if (Math.abs(picture.motionX[mbIndex] - picture.motionX[otherIndex]) >= 4 ||
      Math.abs(picture.motionY[mbIndex] - picture.motionY[otherIndex]) >= 4) {
    return 1;
  }
  return 0;
}

/**
 * 處理一小段邊界。兩側差異不大時才當成假線條，差異很大通常是真的輪廓。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} start - 邊界後方第一個像素在陣列的位置
 * @param {number} across - 跨過邊界走一步，在陣列裡要移動多少
 * @param {number} along - 沿著邊界走一步，在陣列裡要移動多少
 * @param {number} length - 這一段有幾個像素
 * @param {number} strength - 邊界強度（1 到 4）
 * @param {number} qp - 量化參數 QP（0 到 51），越大壓得越兇
 * @param {boolean} isLuma - 是不是亮度平面
 */
function h264FilterEdge(plane, start, across, along, length, strength, qp, isLuma) {
  const alpha = H264_DEBLOCK_ALPHA[qp];
  const beta = H264_DEBLOCK_BETA[qp];
  for (let i = 0; i < length; i += 1) {
    const at = start + i * along;
    const p0 = plane[at - across];
    const p1 = plane[at - 2 * across];
    const q0 = plane[at];
    const q1 = plane[at + across];

    const looksLikeArtifact = Math.abs(p0 - q0) < alpha &&
      Math.abs(p1 - p0) < beta && Math.abs(q1 - q0) < beta;
    if (looksLikeArtifact) {
      if (strength === 4) {
        h264FilterStrong(plane, at, across, alpha, beta, isLuma);
      } else {
        h264FilterNormal(plane, at, across, beta, H264_DEBLOCK_TC0[strength - 1][qp], isLuma);
      }
    }
  }
}

/**
 * 一般濾波：兩側各往中間靠一點。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} at - 邊界後方那個像素在陣列的位置
 * @param {number} across - 跨過邊界走一步，在陣列裡要移動多少
 * @param {number} beta - 同一側相鄰像素的差異門檻
 * @param {number} tc0 - 最多可以改變多少
 * @param {boolean} isLuma - 是不是亮度平面
 */
function h264FilterNormal(plane, at, across, beta, tc0, isLuma) {
  const p0 = plane[at - across];
  const p1 = plane[at - 2 * across];
  const q0 = plane[at];
  const q1 = plane[at + across];
  let limit = tc0;

  if (isLuma) {
    const p2 = plane[at - 3 * across];
    const q2 = plane[at + 2 * across];
    if (Math.abs(p2 - p0) < beta) {
      const change = (p2 + ((p0 + q0 + 1) >> 1) - 2 * p1) >> 1;
      plane[at - 2 * across] = p1 + h264Limit(change, tc0);
      limit += 1;
    }
    if (Math.abs(q2 - q0) < beta) {
      const change = (q2 + ((p0 + q0 + 1) >> 1) - 2 * q1) >> 1;
      plane[at + across] = q1 + h264Limit(change, tc0);
      limit += 1;
    }
  } else {
    limit += 1;
  }
  const delta = h264Limit((4 * (q0 - p0) + (p1 - q1) + 4) >> 3, limit);
  plane[at - across] = h264Clamp(p0 + delta);
  plane[at] = h264Clamp(q0 - delta);
}

/**
 * 強濾波：用在幀內預測的巨集區塊邊界，一次最多改到兩側各 3 個像素。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} at - 邊界後方那個像素在陣列的位置
 * @param {number} across - 跨過邊界走一步，在陣列裡要移動多少
 * @param {number} alpha - 邊界兩側的差異門檻
 * @param {number} beta - 同一側相鄰像素的差異門檻
 * @param {boolean} isLuma - 是不是亮度平面
 */
function h264FilterStrong(plane, at, across, alpha, beta, isLuma) {
  const p0 = plane[at - across];
  const p1 = plane[at - 2 * across];
  const q0 = plane[at];
  const q1 = plane[at + across];
  if (!isLuma) {
    plane[at - across] = (2 * p1 + p0 + q1 + 2) >> 2;
    plane[at] = (2 * q1 + q0 + p1 + 2) >> 2;
    return;
  }

  const p2 = plane[at - 3 * across];
  const q2 = plane[at + 2 * across];
  const isSmooth = Math.abs(p0 - q0) < (alpha >> 2) + 2;
  if (isSmooth && Math.abs(p2 - p0) < beta) {
    const p3 = plane[at - 4 * across];
    plane[at - across] = (p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3;
    plane[at - 2 * across] = (p2 + p1 + p0 + q0 + 2) >> 2;
    plane[at - 3 * across] = (2 * p3 + 3 * p2 + p1 + p0 + q0 + 4) >> 3;
  } else {
    plane[at - across] = (2 * p1 + p0 + q1 + 2) >> 2;
  }
  if (isSmooth && Math.abs(q2 - q0) < beta) {
    const q3 = plane[at + 3 * across];
    plane[at] = (p1 + 2 * p0 + 2 * q0 + 2 * q1 + q2 + 4) >> 3;
    plane[at + across] = (p0 + q0 + q1 + q2 + 2) >> 2;
    plane[at + 2 * across] = (2 * q3 + 3 * q2 + q1 + q0 + p0 + 4) >> 3;
  } else {
    plane[at] = (2 * q1 + q0 + p1 + 2) >> 2;
  }
}

/**
 * 把 value 限制在 -limit 到 limit 之間。
 * @param {number} value - 任意整數
 * @param {number} limit - 上限
 * @returns {number} 限制後的整數
 */
function h264Limit(value, limit) {
  if (value < -limit) {
    return -limit;
  }
  if (value > limit) {
    return limit;
  }
  return value;
}
