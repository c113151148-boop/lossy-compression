/**
 * @file quality-metrics.js - 計算失真與壓縮效果的數值
 *
 * 公式（樣本是 0 到 255 的像素值，誤差是原始值減還原值）：
 *   MSE    = 誤差平方的平均
 *   SNR    = 10 × log10(原始訊號平方的平均 ÷ MSE)
 *   PSNR   = 10 × log10(255 × 255 ÷ MSE)
 *   失真率 = MSE ÷ 原始訊號平方的平均 × 100
 *   壓縮比 = 原檔案大小 ÷ 壓縮後檔案大小
 *   壓縮率 = (1 − 壓縮後檔案大小 ÷ 原檔案大小) × 100
 * 照片用 R、G、B 計算，影片用亮度計算。
 */

/* ---------- 失真 ---------- */

/**
 * 建立累計用的計數器，影片可以一幀一幀加進來。
 * @returns {Object} 計數器，三個總和都從 0 開始
 */
function createDistortionCounter() {
  return {
    squaredErrorSum: 0, // 誤差平方的總和
    signalSum: 0,       // 原始訊號平方的總和
    sampleCount: 0      // 一共比較了幾個樣本
  };
}

/**
 * 比較兩張 RGBA 影像，只看 R、G、B，不看透明度 A。
 * @param {Object} counter - 失真計數器，由 createDistortionCounter 建立
 * @param {Uint8ClampedArray} original - 原始影像的像素
 * @param {Uint8ClampedArray} restored - 還原後的像素
 */
function distortionAddRgba(counter, original, restored) {
  let errorSum = 0;
  let signalSum = 0;
  for (let i = 0; i < original.length; i += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      const before = original[i + channel];
      const error = before - restored[i + channel];
      errorSum += error * error;
      signalSum += before * before;
    }
  }
  counter.squaredErrorSum += errorSum;
  counter.signalSum += signalSum;
  counter.sampleCount += (original.length / 4) * 3;
}

/**
 * 比較兩個灰階平面（影片的亮度 Y），只比較左上角 width x height 的範圍。
 * @param {Object} counter - 失真計數器，由 createDistortionCounter 建立
 * @param {Uint8Array} original - 原始平面
 * @param {number} originalStride - 原始平面一列有幾個像素
 * @param {Uint8Array} restored - 還原後的平面
 * @param {number} restoredStride - 還原後的平面一列有幾個像素
 * @param {number} width - 要比較的寬度
 * @param {number} height - 要比較的高度
 */
function distortionAddPlane(counter, original, originalStride, restored, restoredStride, width, height) {
  let errorSum = 0;
  let signalSum = 0;
  for (let y = 0; y < height; y += 1) {
    const originalRow = y * originalStride;
    const restoredRow = y * restoredStride;
    for (let x = 0; x < width; x += 1) {
      const before = original[originalRow + x];
      const error = before - restored[restoredRow + x];
      errorSum += error * error;
      signalSum += before * before;
    }
  }
  counter.squaredErrorSum += errorSum;
  counter.signalSum += signalSum;
  counter.sampleCount += width * height;
}

/**
 * 把累計的總和換算成各種失真數值。
 * @param {Object} counter - 失真計數器，由 createDistortionCounter 建立
 * @returns {Object} { mse, psnr, snr, distortionPercent }
 */
function distortionSummary(counter) {
  const mse = counter.squaredErrorSum / counter.sampleCount;
  const signalPower = counter.signalSum / counter.sampleCount;
  const summary = {
    mse: mse,
    psnr: Infinity,          // 完全相同時，PSNR 是無限大
    snr: Infinity,
    distortionPercent: 0
  };
  if (mse > 0) {
    summary.psnr = 10 * Math.log10((255 * 255) / mse);
    if (signalPower > 0) {
      summary.snr = 10 * Math.log10(signalPower / mse);
      summary.distortionPercent = (mse / signalPower) * 100;
    } else {
      // 原圖全黑時沒有訊號能量可以當分母
      summary.snr = NaN;
      summary.distortionPercent = NaN;
    }
  }
  return summary;
}

/* ---------- 檔案大小 ---------- */

/**
 * 計算壓縮比與壓縮率。壓縮率是負數時，代表檔案反而變大。
 * @param {number} originalBytes - 原檔案大小（byte）
 * @param {number} compressedBytes - 壓縮後檔案大小（byte）
 * @returns {Object} { ratio: 壓縮比, ratePercent: 壓縮率 }
 */
function compressionSummary(originalBytes, compressedBytes) {
  return {
    ratio: originalBytes / compressedBytes,
    ratePercent: (1 - compressedBytes / originalBytes) * 100
  };
}
