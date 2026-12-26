/**
 * @file h264-motion.js - 動態補償：從前一幀搬移像素來猜這一塊
 *
 * 移動向量記錄「往哪個方向移動多少」，單位是 1/4 個像素。這個檔案分成四個部分：
 *   1. 照移動向量從前一幀取出 16x16 的預測，小數位置用內插算出來。
 *   2. 用鄰居的移動方向猜測向量，檔案裡只存和猜測的差。
 *   3. 用 2D 對數搜尋找出最好的移動向量，只有編碼器需要。
 *   4. 用 SAD 比較兩個區塊有多像。
 */

/* ---------- 動態補償：照移動向量取出預測 ---------- */

/** 暫存區的邊長。計算半像素需要往外多拿一圈，所以是 21（16 + 左上 2 + 右下 3）。 */
const H264_WINDOW = 21;
const h264LumaWindow = new Int32Array(H264_WINDOW * H264_WINDOW);

/** 兩個基本結果的暫存區，1/4 像素由它們取平均。 */
const h264Half = {
  first: new Int32Array(256),
  second: new Int32Array(256)
};

/**
 * 從參考畫面取出 16x16 亮度預測。
 * @param {Object} reference - 參考畫面，也就是前一幀還原後的樣子
 * @param {number} positionX - 在參考畫面中的 x 位置，單位 1/4 像素
 * @param {number} positionY - 在參考畫面中的 y 位置，單位 1/4 像素
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictLuma(reference, positionX, positionY, output) {
  const wholeX = positionX >> 2;
  const wholeY = positionY >> 2;
  const fractionX = positionX & 3;
  const fractionY = positionY & 3;
  h264LoadWindow(reference.y, reference.width, reference.height, wholeX - 2, wholeY - 2);

  // 整數位置：直接照抄
  if (fractionX === 0 && fractionY === 0) {
    h264CopyWhole(0, 0, output);
    return;
  }

  // 其他 15 種小數位置，都是由兩個基本結果取平均而來。
  // 決定要用哪兩個，規則來自 H.264 標準文件 8.4.2.2.1。
  const first = h264Half.first;
  const second = h264Half.second;
  let needAverage = true;

  if (fractionY === 0) {
    // 只有水平移動
    h264HalfHorizontal(0, first);
    if (fractionX === 2) {
      needAverage = false;
    } else {
      h264CopyWhole(fractionX >> 1, 0, second);
    }
  } else if (fractionX === 0) {
    // 只有垂直移動
    h264HalfVertical(0, first);
    if (fractionY === 2) {
      needAverage = false;
    } else {
      h264CopyWhole(0, fractionY >> 1, second);
    }
  } else if (fractionX === 2) {
    h264HalfCenter(first);
    if (fractionY === 2) {
      needAverage = false;
    } else {
      h264HalfHorizontal(fractionY >> 1, second);
    }
  } else if (fractionY === 2) {
    h264HalfCenter(first);
    h264HalfVertical(fractionX >> 1, second);
  } else {
    // 四個斜角的 1/4 位置
    h264HalfHorizontal(fractionY >> 1, first);
    h264HalfVertical(fractionX >> 1, second);
  }

  for (let i = 0; i < 256; i += 1) {
    if (needAverage) {
      output[i] = (first[i] + second[i] + 1) >> 1;
    } else {
      output[i] = first[i];
    }
  }
}

/**
 * 把參考畫面的 21x21 區域抄到暫存區；超出畫面的地方重複邊緣像素。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {number} left - 區域左上角的 x 座標，可以是負數
 * @param {number} top - 區域左上角的 y 座標，可以是負數
 */
function h264LoadWindow(plane, width, height, left, top) {
  const window = h264LumaWindow;
  const isInside = left >= 0 && top >= 0 &&
                   left + H264_WINDOW <= width && top + H264_WINDOW <= height;
  for (let y = 0; y < H264_WINDOW; y += 1) {
    if (isInside) {
      const row = (top + y) * width + left;
      for (let x = 0; x < H264_WINDOW; x += 1) {
        window[y * H264_WINDOW + x] = plane[row + x];
      }
    } else {
      const sourceY = Math.max(0, Math.min(height - 1, top + y));
      for (let x = 0; x < H264_WINDOW; x += 1) {
        const sourceX = Math.max(0, Math.min(width - 1, left + x));
        window[y * H264_WINDOW + x] = plane[sourceY * width + sourceX];
      }
    }
  }
}

/**
 * 整數位置：直接照抄暫存區裡的 16x16。
 * @param {number} shiftX - 往右多移 0 或 1 個像素
 * @param {number} shiftY - 往下多移 0 或 1 個像素
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264CopyWhole(shiftX, shiftY, output) {
  for (let y = 0; y < 16; y += 1) {
    const row = (y + 2 + shiftY) * H264_WINDOW + 2 + shiftX;
    for (let x = 0; x < 16; x += 1) {
      output[y * 16 + x] = h264LumaWindow[row + x];
    }
  }
}

/**
 * 六點濾波器：用左右各 3 個像素推算正中間的半像素，權重是 1、-5、20、20、-5、1。
 * @param {Int32Array} values - 像素陣列
 * @param {number} center - 半像素左邊（或上面）那一格的位置
 * @param {number} step - 走到下一個像素要加多少：1 是水平，一列的寬度是垂直
 * @returns {number} 還沒除以 32 的總和
 */
function h264SixTap(values, center, step) {
  return values[center - 2 * step] - 5 * values[center - step] +
         20 * values[center] + 20 * values[center + step] -
         5 * values[center + 2 * step] + values[center + 3 * step];
}

/**
 * 算出水平方向的半像素。
 * @param {number} shiftY - 往下多移 0 或 1 個像素
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264HalfHorizontal(shiftY, output) {
  for (let y = 0; y < 16; y += 1) {
    const row = (y + 2 + shiftY) * H264_WINDOW + 2;
    for (let x = 0; x < 16; x += 1) {
      output[y * 16 + x] = h264Clamp((h264SixTap(h264LumaWindow, row + x, 1) + 16) >> 5);
    }
  }
}

/**
 * 算出垂直方向的半像素。
 * @param {number} shiftX - 往右多移 0 或 1 個像素
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264HalfVertical(shiftX, output) {
  for (let y = 0; y < 16; y += 1) {
    const row = (y + 2) * H264_WINDOW + 2 + shiftX;
    for (let x = 0; x < 16; x += 1) {
      const sum = h264SixTap(h264LumaWindow, row + x, H264_WINDOW);
      output[y * 16 + x] = h264Clamp((sum + 16) >> 5);
    }
  }
}

/** h264HalfCenter 先做完水平方向的結果。 */
const h264CenterRows = new Int32Array(16 * H264_WINDOW);

/**
 * 水平、垂直都在半像素：先做水平（保留精度），再做垂直。
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264HalfCenter(output) {
  for (let y = 0; y < H264_WINDOW; y += 1) {
    const row = y * H264_WINDOW + 2;
    for (let x = 0; x < 16; x += 1) {
      h264CenterRows[y * 16 + x] = h264SixTap(h264LumaWindow, row + x, 1);
    }
  }
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const sum = h264SixTap(h264CenterRows, (y + 2) * 16 + x, 16);
      output[y * 16 + x] = h264Clamp((sum + 512) >> 10);
    }
  }
}

/**
 * 取出 8x8 色度預測。色度長寬只有一半，所以同一個向量變成 1/8 像素單位，
 * 用周圍 4 個像素依距離加權平均。
 * @param {Uint8Array} plane - 參考畫面的 U 或 V 平面
 * @param {number} width - 平面寬度
 * @param {number} height - 平面高度
 * @param {number} positionX - x 位置，單位 1/8 像素
 * @param {number} positionY - y 位置，單位 1/8 像素
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictChroma(plane, width, height, positionX, positionY, output) {
  const wholeX = positionX >> 3;
  const wholeY = positionY >> 3;
  const fractionX = positionX & 7;
  const fractionY = positionY & 7;
  for (let y = 0; y < 8; y += 1) {
    const row0 = Math.max(0, Math.min(height - 1, wholeY + y)) * width;
    const row1 = Math.max(0, Math.min(height - 1, wholeY + y + 1)) * width;
    for (let x = 0; x < 8; x += 1) {
      const x0 = Math.max(0, Math.min(width - 1, wholeX + x));
      const x1 = Math.max(0, Math.min(width - 1, wholeX + x + 1));
      const sum = (8 - fractionX) * (8 - fractionY) * plane[row0 + x0] +
                  fractionX * (8 - fractionY) * plane[row0 + x1] +
                  (8 - fractionX) * fractionY * plane[row1 + x0] +
                  fractionX * fractionY * plane[row1 + x1];
      output[y * 8 + x] = (sum + 32) >> 6;
    }
  }
}

/* ---------- 猜測移動向量 ---------- */

/**
 * 猜測移動向量。相鄰區塊通常往同一個方向移動，
 * 所以用左、上、右上三個鄰居的中位數來猜，檔案裡只存「實際向量 - 猜測向量」。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @returns {Object} 猜測的向量 { x, y }
 */
function h264GuessMotion(picture, mbX, mbY) {
  const columns = picture.mbColumns;
  const index = mbY * columns + mbX;
  const a = h264MotionNeighbor(picture, index - 1, mbX > 0);       // 左
  const b = h264MotionNeighbor(picture, index - columns, mbY > 0); // 上
  let c = h264MotionNeighbor(picture, index - columns + 1, mbY > 0 && mbX < columns - 1); // 右上
  if (!c.exists) {
    c = h264MotionNeighbor(picture, index - columns - 1, mbY > 0 && mbX > 0); // 改用左上
  }

  if (!b.exists && !c.exists && a.exists) {
    return { x: a.x, y: a.y };
  }
  // 只有一個鄰居使用動態補償時，直接用它的向量
  const movingCount = a.moving + b.moving + c.moving;
  if (movingCount === 1) {
    if (a.moving === 1) {
      return { x: a.x, y: a.y };
    }
    if (b.moving === 1) {
      return { x: b.x, y: b.y };
    }
    return { x: c.x, y: c.y };
  }
  return { x: h264Median(a.x, b.x, c.x), y: h264Median(a.y, b.y, c.y) };
}

/**
 * 讀出一個鄰居的移動向量。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} index - 鄰居是第幾個巨集區塊
 * @param {boolean} exists - 鄰居是否存在
 * @returns {Object} { exists, moving, x, y }，moving 是 1 代表它使用動態補償
 */
function h264MotionNeighbor(picture, index, exists) {
  const neighbor = { exists: exists, moving: 0, x: 0, y: 0 };
  if (exists && !h264IsIntra(picture.mbTypes[index])) {
    neighbor.moving = 1;
    neighbor.x = picture.motionX[index];
    neighbor.y = picture.motionY[index];
  }
  return neighbor;
}

/**
 * 三個數字的中位數。
 * @param {number} a - 第一個數字
 * @param {number} b - 第二個數字
 * @param {number} c - 第三個數字
 * @returns {number} 中位數
 */
function h264Median(a, b, c) {
  return a + b + c - Math.min(a, b, c) - Math.max(a, b, c);
}

/**
 * 算出 SKIP 區塊的移動向量。
 * SKIP 完全不存向量，由編碼端和解碼端用同樣規則推出來。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @returns {Object} 移動向量 { x, y }
 */
function h264SkipMotion(picture, mbX, mbY) {
  const index = mbY * picture.mbColumns + mbX;
  const a = h264MotionNeighbor(picture, index - 1, mbX > 0);
  const b = h264MotionNeighbor(picture, index - picture.mbColumns, mbY > 0);
  const aIsStill = a.moving === 1 && a.x === 0 && a.y === 0;
  const bIsStill = b.moving === 1 && b.x === 0 && b.y === 0;
  if (!a.exists || !b.exists || aIsStill || bIsStill) {
    return { x: 0, y: 0 };
  }
  return h264GuessMotion(picture, mbX, mbY);
}

/* ---------- 搜尋移動向量 ---------- */

/**
 * 用 2D 對數搜尋找出最好的移動向量：
 * 以目前最好的位置為中心，檢查周圍 8 個點，間隔從 16 開始，每輪減半，直到 1 個像素。
 * 最後再用 1/2、1/4 像素微調。
 * @param {Object} source - 原始畫面
 * @param {Object} reference - 參考畫面，也就是前一幀還原後的樣子
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {Object} guess - 猜測的向量，由 h264GuessMotion 取得
 * @param {number} lambda - 一個位元值多少失真
 * @returns {Object} { x, y, cost }，向量的單位是 1/4 像素
 */
function h264SearchMotion(source, reference, mbX, mbY, guess, lambda) {
  const search = {
    source: source,
    reference: reference,
    left: mbX * 16,
    top: mbY * 16,
    guess: guess,
    lambda: lambda,
    bestX: 0,      // 整數像素單位
    bestY: 0,
    bestCost: Infinity
  };
  // 兩個起點：不動，以及鄰居的移動方向
  h264TryWhole(search, 0, 0);
  h264TryWhole(search, Math.round(guess.x / 4), Math.round(guess.y / 4));

  let offset = 16;
  while (offset >= 1) {
    const centerX = search.bestX;
    const centerY = search.bestY;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx !== 0 || dy !== 0) {
          h264TryWhole(search, centerX + dx * offset, centerY + dy * offset);
        }
      }
    }
    offset = offset / 2;
  }
  return h264RefineMotion(search);
}

/**
 * 試一個整數像素的位置，比目前最好的還好就記下來。
 * @param {Object} search - 搜尋的狀態，格式見 h264SearchMotion
 * @param {number} moveX - 水平移動幾個像素
 * @param {number} moveY - 垂直移動幾個像素
 */
function h264TryWhole(search, moveX, moveY) {
  const width = search.reference.width;
  const x = search.left + moveX;
  const y = search.top + moveY;
  if (x < 0 || y < 0 || x + 16 > width || y + 16 > search.reference.height) {
    return; // 搜尋時不超出畫面
  }
  const vectorCost = h264VectorCost(search, moveX * 4, moveY * 4);
  const sad = h264SadWhole(search.source.y, search.reference.y, width,
    search.top * width + search.left, y * width + x, search.bestCost - vectorCost);
  if (sad + vectorCost < search.bestCost) {
    search.bestCost = sad + vectorCost;
    search.bestX = moveX;
    search.bestY = moveY;
  }
}

/**
 * 存這個向量的代價。向量離猜測越遠，要用越多位元。
 * @param {Object} search - 搜尋的狀態，格式見 h264SearchMotion
 * @param {number} vectorX - 水平移動，單位 1/4 像素
 * @param {number} vectorY - 垂直移動，單位 1/4 像素
 * @returns {number} 位元數乘上 lambda
 */
function h264VectorCost(search, vectorX, vectorY) {
  const bits = h264SignedBits(vectorX - search.guess.x) +
               h264SignedBits(vectorY - search.guess.y);
  return search.lambda * bits;
}

/** 微調時，正在嘗試的預測。 */
const h264SearchBlock = new Int32Array(256);

/**
 * 在最好的整數位置周圍，再找 1/2 與 1/4 像素的位置。
 * @param {Object} search - 搜尋的狀態，格式見 h264SearchMotion
 * @returns {Object} { x, y, cost }，向量的單位是 1/4 像素
 */
function h264RefineMotion(search) {
  let best = { x: search.bestX * 4, y: search.bestY * 4, cost: search.bestCost };
  // step 2 是半像素，step 1 是 1/4 像素
  for (let step = 2; step >= 1; step -= 1) {
    const centerX = best.x;
    const centerY = best.y;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (dx !== 0 || dy !== 0) {
          const x = centerX + dx * step;
          const y = centerY + dy * step;
          const cost = h264FractionCost(search, x, y);
          if (cost < best.cost) {
            best = { x: x, y: y, cost: cost };
          }
        }
      }
    }
  }
  return best;
}

/**
 * 某個小數位置的代價：不像的程度，加上存這個向量要花的位元。
 * @param {Object} search - 搜尋的狀態，格式見 h264SearchMotion
 * @param {number} vectorX - 水平移動，單位 1/4 像素
 * @param {number} vectorY - 垂直移動，單位 1/4 像素
 * @returns {number} 代價，越小越好
 */
function h264FractionCost(search, vectorX, vectorY) {
  h264PredictLuma(search.reference, search.left * 4 + vectorX,
    search.top * 4 + vectorY, h264SearchBlock);
  const sad = h264SadBlock(search.source.y, search.source.width,
    search.left, search.top, 16, h264SearchBlock);
  return sad + h264VectorCost(search, vectorX, vectorY);
}

/* ---------- 比較兩個區塊有多像 ---------- */

/**
 * SAD：兩個 16x16 區塊逐點相減、取絕對值再加總，越小代表越像。
 * 把 SAD 除以 256 就是平均每點的誤差 MAD。
 * @param {Uint8Array} source - 原始畫面的亮度
 * @param {Uint8Array} reference - 參考畫面的亮度
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} sourceAt - 原始區塊左上角在陣列的位置
 * @param {number} referenceAt - 參考區塊左上角在陣列的位置
 * @param {number} limit - 總和超過這個值就提早放棄，節省時間
 * @returns {number} 差異的總和
 */
function h264SadWhole(source, reference, stride, sourceAt, referenceAt, limit) {
  let sum = 0;
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const difference = source[sourceAt + x] - reference[referenceAt + x];
      if (difference < 0) {
        sum -= difference;
      } else {
        sum += difference;
      }
    }
    if (sum >= limit) {
      return sum;
    }
    sourceAt += stride;
    referenceAt += stride;
  }
  return sum;
}

/**
 * 原始畫面與一個預測區塊的 SAD。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 * @param {number} size - 區塊邊長
 * @param {Int32Array} prediction - 預測的像素
 * @returns {number} 差異的總和
 */
function h264SadBlock(plane, stride, left, top, size, prediction) {
  let sum = 0;
  for (let y = 0; y < size; y += 1) {
    const row = (top + y) * stride + left;
    for (let x = 0; x < size; x += 1) {
      const difference = plane[row + x] - prediction[y * size + x];
      if (difference < 0) {
        sum -= difference;
      } else {
        sum += difference;
      }
    }
  }
  return sum;
}
