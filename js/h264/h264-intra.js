/**
 * @file h264-intra.js - 幀內預測：用旁邊已經還原的像素猜這一塊
 *
 * 平坦的地方整塊 16x16 一起猜（4 種模式），細節多的地方切成 4x4 分別猜（9 種模式）。
 * 顏色固定用 8x8（4 種模式）。編碼器與解碼器使用同樣的函式，猜出來的結果才會一樣。
 * 這裡只負責「照某種模式做出預測」，選哪一種模式由 h264-encoder.js 決定。
 */

/* ---------- 16x16 亮度與 8x8 色度 ---------- */

/**
 * 檢查需要的鄰居是否存在，存在才能使用這種模式。
 * 模式：0 垂直，上排往下拉；1 水平，左排往右拉；2 DC，取平均；3 平面，斜坡。
 * @param {number} mode - 16x16 的模式編號
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @returns {boolean} 可以使用時為 true
 */
function h264CanUseIntra16Mode(mode, mbX, mbY) {
  if (mode === 0) {
    return mbY > 0;
  }
  if (mode === 1) {
    return mbX > 0;
  }
  if (mode === 3) {
    return mbX > 0 && mbY > 0;
  }
  return true; // DC 隨時可用
}

/**
 * 做出 16x16 亮度的預測。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} mode - 16x16 的模式編號
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictIntra16(plane, stride, mbX, mbY, mode, output) {
  h264PredictSquare(plane, stride, mbX, mbY, 16, mode, output);
}

/**
 * 檢查色度可不可以使用這種模式。
 * 色度也有同樣 4 種模式，只是標準給的編號不同：0 DC、1 水平、2 垂直、3 平面。
 * @param {number} mode - 色度的模式編號
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @returns {boolean} 可以使用時為 true
 */
function h264CanUseChromaMode(mode, mbX, mbY) {
  if (mode === 0) {
    return true;
  }
  if (mode === 1) {
    return mbX > 0;
  }
  if (mode === 2) {
    return mbY > 0;
  }
  return mbX > 0 && mbY > 0;
}

/**
 * 做出 8x8 色度的預測，U 與 V 分別呼叫一次。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} mode - 色度的模式編號
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictIntraChroma(plane, stride, mbX, mbY, mode, output) {
  if (mode === 0) {
    h264PredictChromaDc(plane, stride, mbX, mbY, output);
  } else if (mode === 1) {
    h264PredictSquare(plane, stride, mbX, mbY, 8, 1, output);
  } else if (mode === 2) {
    h264PredictSquare(plane, stride, mbX, mbY, 8, 0, output);
  } else {
    h264PredictSquare(plane, stride, mbX, mbY, 8, 3, output);
  }
}

/**
 * 色度的 DC 模式比較特別：8x8 裡的四個 4x4 小塊各自取平均。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictChromaDc(plane, stride, mbX, mbY, output) {
  const left = mbX * 8;
  const top = mbY * 8;
  for (let block = 0; block < 4; block += 1) {
    const offsetX = (block % 2) * 4;
    const offsetY = Math.floor(block / 2) * 4;
    let useLeft = mbX > 0;
    let useTop = mbY > 0;
    if (block === 1 && useTop) {
      useLeft = false; // 右上小塊離左邊太遠，優先只看上面
    }
    if (block === 2 && useLeft) {
      useTop = false;  // 左下小塊離上面太遠，優先只看左邊
    }

    let sum = 0;
    let count = 0;
    for (let i = 0; i < 4; i += 1) {
      if (useTop) {
        sum += plane[(top - 1) * stride + left + offsetX + i];
        count += 1;
      }
      if (useLeft) {
        sum += plane[(top + offsetY + i) * stride + left - 1];
        count += 1;
      }
    }
    let average = 128;
    if (count > 0) {
      average = Math.floor((sum + count / 2) / count);
    }
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        output[(offsetY + y) * 8 + offsetX + x] = average;
      }
    }
  }
}

/**
 * 16x16 與 8x8 共用的垂直、水平、DC、平面預測。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} size - 區塊邊長，16 或 8
 * @param {number} mode - 0 垂直、1 水平、2 DC、3 平面
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictSquare(plane, stride, mbX, mbY, size, mode, output) {
  const left = mbX * size;
  const top = mbY * size;
  const above = (top - 1) * stride + left; // 上面那一排的起點

  if (mode === 0) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        output[y * size + x] = plane[above + x];
      }
    }
  } else if (mode === 1) {
    for (let y = 0; y < size; y += 1) {
      const value = plane[(top + y) * stride + left - 1];
      for (let x = 0; x < size; x += 1) {
        output[y * size + x] = value;
      }
    }
  } else if (mode === 2) {
    const average = h264AverageOfNeighbors(plane, stride, left, top, size, mbX > 0, mbY > 0);
    output.fill(average, 0, size * size);
  } else {
    h264PredictPlane(plane, stride, left, top, size, output);
  }
}

/**
 * 算出左邊與上面鄰居的平均。兩邊都沒有時用中間值 128。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 * @param {number} size - 區塊邊長
 * @param {boolean} hasLeft - 左邊有沒有鄰居
 * @param {boolean} hasTop - 上面有沒有鄰居
 * @returns {number} 平均值
 */
function h264AverageOfNeighbors(plane, stride, left, top, size, hasLeft, hasTop) {
  let sum = 0;
  let count = 0;
  if (hasTop) {
    for (let x = 0; x < size; x += 1) {
      sum += plane[(top - 1) * stride + left + x];
    }
    count += size;
  }
  if (hasLeft) {
    for (let y = 0; y < size; y += 1) {
      sum += plane[(top + y) * stride + left - 1];
    }
    count += size;
  }
  if (count === 0) {
    return 128;
  }
  return Math.floor((sum + count / 2) / count);
}

/**
 * 平面預測：估計水平與垂直方向的斜率，做出漸層。
 * @param {Uint8Array} plane - 一個平面的像素
 * @param {number} stride - 平面上一列有幾個像素，往下走一列就加上這個數字
 * @param {number} left - 區塊左上角的 x 座標
 * @param {number} top - 區塊左上角的 y 座標
 * @param {number} size - 區塊邊長，16 或 8
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictPlane(plane, stride, left, top, size, output) {
  const half = size / 2;
  const above = (top - 1) * stride + left;
  let horizontalSum = 0;
  let verticalSum = 0;
  for (let i = 0; i < half; i += 1) {
    horizontalSum += (i + 1) * (plane[above + half + i] - plane[above + half - 2 - i]);
    verticalSum += (i + 1) * (plane[(top + half + i) * stride + left - 1] -
                              plane[(top + half - 2 - i) * stride + left - 1]);
  }
  let factor = 34; // 8x8 色度
  if (size === 16) {
    factor = 5;    // 16x16 亮度
  }
  const slopeX = (factor * horizontalSum + 32) >> 6;
  const slopeY = (factor * verticalSum + 32) >> 6;
  const base = 16 * (plane[(top + size - 1) * stride + left - 1] + plane[above + size - 1]);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const value = (base + slopeX * (x - half + 1) + slopeY * (y - half + 1) + 16) >> 5;
      output[y * size + x] = h264Clamp(value);
    }
  }
}

/* ---------- 4x4 亮度：鄰居像素 ---------- */

/**
 * 一個 4x4 小塊的鄰居，由 h264LoadNeighbors 填入。
 * edge 是把鄰居排成一條線，從左下角繞到右上角，斜向預測就能用同一條公式：
 *   index:  0  1  2  3 | 4 | 5  6  7  8 | 9 10 11 12
 *          左下 ... 左上 |角落|   上面     |   右上
 */
const h264Neighbors = {
  edge: new Int32Array(13),
  hasLeft: false,
  hasTop: false,
  hasCorner: false
};

/**
 * 把 4x4 小塊周圍的像素收集到 h264Neighbors。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} block - 巨集區塊裡的第幾個 4x4 小塊（0 到 15）
 * @returns {Object} h264Neighbors，會重複使用，不要保留它
 */
function h264LoadNeighbors(picture, mbX, mbY, block) {
  const plane = picture.y;
  const stride = picture.width;
  const blockX = H264_BLOCK_X[block];
  const blockY = H264_BLOCK_Y[block];
  const left = mbX * 16 + blockX * 4;
  const top = mbY * 16 + blockY * 4;
  const edge = h264Neighbors.edge;

  h264Neighbors.hasLeft = left > 0;
  h264Neighbors.hasTop = top > 0;
  h264Neighbors.hasCorner = left > 0 && top > 0;

  if (h264Neighbors.hasLeft) {
    for (let i = 0; i < 4; i += 1) {
      edge[3 - i] = plane[(top + i) * stride + left - 1];
    }
  }
  if (h264Neighbors.hasCorner) {
    edge[4] = plane[(top - 1) * stride + left - 1];
  }
  if (h264Neighbors.hasTop) {
    const above = (top - 1) * stride + left;
    const hasTopRight = h264HasTopRight(picture, mbX, mbY, block);
    for (let i = 0; i < 4; i += 1) {
      edge[5 + i] = plane[above + i];
    }
    for (let i = 4; i < 8; i += 1) {
      if (hasTopRight) {
        edge[5 + i] = plane[above + i];
      } else {
        edge[5 + i] = plane[above + 3]; // 右上還沒解碼，重複最後一個像素
      }
    }
  }
  return h264Neighbors;
}

/**
 * 右上方的小塊是否已經解碼。由 4x4 小塊的編碼順序決定。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} block - 巨集區塊裡的第幾個 4x4 小塊（0 到 15）
 * @returns {boolean} 已經解碼時為 true
 */
function h264HasTopRight(picture, mbX, mbY, block) {
  if (block === 3 || block === 7 || block === 11 || block === 13 || block === 15) {
    return false;
  }
  if (block === 5) {
    return mbY > 0 && mbX < picture.mbColumns - 1; // 要看右上的巨集區塊
  }
  return true;
}

/* ---------- 4x4 亮度：9 種模式 ---------- */

/**
 * 檢查需要的鄰居是否存在，存在才能使用這種模式。
 * @param {number} mode - 4x4 的模式編號（0 到 8）
 * @param {Object} neighbors - 周圍的像素，由 h264LoadNeighbors 取得
 * @returns {boolean} 可以使用時為 true
 */
function h264CanUseIntra4Mode(mode, neighbors) {
  if (mode === 0 || mode === 3 || mode === 7) {
    return neighbors.hasTop;
  }
  if (mode === 1 || mode === 8) {
    return neighbors.hasLeft;
  }
  if (mode === 2) {
    return true;
  }
  return neighbors.hasCorner; // 4、5、6 需要左邊、上面與角落
}

/**
 * 做出一個 4x4 小塊的預測。
 * @param {Object} neighbors - 周圍的像素，由 h264LoadNeighbors 取得
 * @param {number} mode - 4x4 的模式編號（0 到 8）
 * @param {Int32Array} output - 存放結果的陣列
 */
function h264PredictIntra4(neighbors, mode, output) {
  const edge = neighbors.edge;
  if (mode === 2) {
    output.fill(h264Intra4Average(neighbors), 0, 16);
    return;
  }
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1) {
      let value = 0;
      if (mode === 0) {
        value = edge[5 + x];                       // 垂直
      } else if (mode === 1) {
        value = edge[3 - y];                       // 水平
      } else if (mode === 3) {
        value = h264DiagonalDownLeft(edge, x, y);  // 往左下 45 度
      } else if (mode === 4) {
        value = h264Average3(edge, 4 + x - y);     // 往右下 45 度
      } else if (mode === 5) {
        value = h264VerticalRight(edge, x, y);     // 垂直偏右
      } else if (mode === 6) {
        value = h264HorizontalDown(edge, x, y);    // 水平偏下
      } else if (mode === 7) {
        value = h264VerticalLeft(edge, x, y);      // 垂直偏左
      } else {
        value = h264HorizontalUp(edge, x, y);      // 水平偏上
      }
      output[y * 4 + x] = value;
    }
  }
}

/**
 * 兩點平均，四捨五入成整數。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} i - 第一點在 edge 的位置，第二點是下一格
 * @returns {number} 平均值
 */
function h264Average2(edge, i) {
  return (edge[i] + edge[i + 1] + 1) >> 1;
}

/**
 * 三點加權平均，中間的權重是 2。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} center - 中間那一點在 edge 的位置
 * @returns {number} 平均值
 */
function h264Average3(edge, center) {
  return (edge[center - 1] + 2 * edge[center] + edge[center + 1] + 2) >> 2;
}

/**
 * 模式 2（DC）：鄰居的平均。
 * @param {Object} neighbors - 周圍的像素，由 h264LoadNeighbors 取得
 * @returns {number} 平均值，沒有鄰居時是 128
 */
function h264Intra4Average(neighbors) {
  const edge = neighbors.edge;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < 4; i += 1) {
    if (neighbors.hasTop) {
      sum += edge[5 + i];
      count += 1;
    }
    if (neighbors.hasLeft) {
      sum += edge[i];
      count += 1;
    }
  }
  if (count === 0) {
    return 128;
  }
  return Math.floor((sum + count / 2) / count);
}

/**
 * 模式 3：沿著左下方向 45 度。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} x - 小塊裡的第幾行（0 到 3）
 * @param {number} y - 小塊裡的第幾列（0 到 3）
 * @returns {number} 預測的像素值
 */
function h264DiagonalDownLeft(edge, x, y) {
  if (x === 3 && y === 3) {
    return (edge[11] + 3 * edge[12] + 2) >> 2;
  }
  return h264Average3(edge, 6 + x + y);
}

/**
 * 模式 5：接近垂直，稍微偏右。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} x - 小塊裡的第幾行（0 到 3）
 * @param {number} y - 小塊裡的第幾列（0 到 3）
 * @returns {number} 預測的像素值
 */
function h264VerticalRight(edge, x, y) {
  const slope = 2 * x - y;
  if (slope < -1) {
    return h264Average3(edge, 5 - y);
  }
  if (slope === -1) {
    return h264Average3(edge, 4);
  }
  const i = 4 + x - (y >> 1);
  if (slope % 2 === 0) {
    return h264Average2(edge, i);
  }
  return h264Average3(edge, i);
}

/**
 * 模式 6：接近水平，稍微偏下。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} x - 小塊裡的第幾行（0 到 3）
 * @param {number} y - 小塊裡的第幾列（0 到 3）
 * @returns {number} 預測的像素值
 */
function h264HorizontalDown(edge, x, y) {
  const slope = 2 * y - x;
  if (slope < -1) {
    return h264Average3(edge, 3 + x);
  }
  if (slope === -1) {
    return h264Average3(edge, 4);
  }
  const i = 3 - (y - (x >> 1));
  if (slope % 2 === 0) {
    return h264Average2(edge, i);
  }
  return h264Average3(edge, i + 1);
}

/**
 * 模式 7：接近垂直，稍微偏左。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} x - 小塊裡的第幾行（0 到 3）
 * @param {number} y - 小塊裡的第幾列（0 到 3）
 * @returns {number} 預測的像素值
 */
function h264VerticalLeft(edge, x, y) {
  const i = 5 + x + (y >> 1);
  if (y % 2 === 0) {
    return h264Average2(edge, i);
  }
  return h264Average3(edge, i + 1);
}

/**
 * 模式 8：接近水平，稍微偏上。
 * @param {Int32Array} edge - 排成一條線的 13 個鄰居像素，排法見 h264Neighbors
 * @param {number} x - 小塊裡的第幾行（0 到 3）
 * @param {number} y - 小塊裡的第幾列（0 到 3）
 * @returns {number} 預測的像素值
 */
function h264HorizontalUp(edge, x, y) {
  // 這個模式只看左邊，edge[3] 是最上面、edge[0] 是最下面
  const slope = x + 2 * y;
  const i = y + (x >> 1);
  if (slope > 5) {
    return edge[0];
  }
  if (slope === 5) {
    return (edge[1] + 3 * edge[0] + 2) >> 2;
  }
  if (slope % 2 === 0) {
    return (edge[3 - i] + edge[2 - i] + 1) >> 1;
  }
  return h264Average3(edge, 2 - i);
}

/* ---------- 4x4 亮度：猜測模式 ---------- */

/**
 * 猜測這個 4x4 小塊會用哪種模式：取左邊與上面鄰居模式中較小的那個。
 * 猜中時只需要 1 個位元。
 * @param {Object} picture - 正在處理的畫面，格式見 h264CreatePicture
 * @param {number} mbX - 巨集區塊在第幾行（由左到右，從 0 開始）
 * @param {number} mbY - 巨集區塊在第幾列（由上到下，從 0 開始）
 * @param {number} block - 巨集區塊裡的第幾個 4x4 小塊（0 到 15）
 * @returns {number} 猜測的模式編號
 */
function h264GuessIntra4Mode(picture, mbX, mbY, block) {
  const stride = picture.mbColumns * 4;
  const x = mbX * 4 + H264_BLOCK_X[block];
  const y = mbY * 4 + H264_BLOCK_Y[block];
  if (x === 0 || y === 0) {
    return 2;
  }
  const leftMode = picture.intra4Modes[y * stride + x - 1];
  const topMode = picture.intra4Modes[(y - 1) * stride + x];
  return Math.min(leftMode, topMode);
}
