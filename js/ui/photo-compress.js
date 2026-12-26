/**
 * @file photo-compress.js - 照片壓縮的畫面
 *
 * 流程：上傳 -> 預覽原圖 -> 按下壓縮 -> jpegEncode -> jpegDecode -> 計算失真 -> 顯示結果。
 */

/* ---------- 按鈕與上傳 ---------- */

/** 照片壓縮畫面目前的狀態 */
const photoState = {
  file: null,        // 使用者上傳的檔案
  picture: null,     // 瀏覽器載入後的 <img>
  original: null,    // 送進編碼器的像素 { width, height, data }
  compressed: null,  // 壓縮後的 .jpg 內容（Uint8Array）
  view: "original"   // 目前的檢視方式，見 setPhotoView
};

/** 網站啟動時執行一次，設定每個按鈕要做的事。 */
function setupPhotoPage() {
  setupFileDrop("photo-stage", "photo-input", loadPhoto);
  byId("photo-sample").addEventListener("click", function () {
    createSamplePhoto(loadPhoto);
  });
  byId("photo-replace").addEventListener("click", function () {
    byId("photo-input").click();
  });
  byId("photo-quality").addEventListener("input", function () {
    setText("photo-quality-value", byId("photo-quality").value);
  });
  byId("photo-form").addEventListener("submit", function (event) {
    event.preventDefault();
    startPhotoCompression();
  });
  byId("photo-download").addEventListener("click", function () {
    saveFile(new Blob([photoState.compressed], { type: "image/jpeg" }),
      baseName(photoState.file.name) + "_壓縮.jpg", "photo-status");
  });
  byId("photo-to-unpack").addEventListener("click", function () {
    const name = baseName(photoState.file.name) + "_壓縮.jpg";
    showView("photo-unpack");
    unpackPhotoFile(new File([photoState.compressed], name, { type: "image/jpeg" }));
  });

  const viewButtons = document.querySelectorAll("#photo-views button");
  for (let i = 0; i < viewButtons.length; i += 1) {
    viewButtons[i].addEventListener("click", function () {
      setPhotoView(viewButtons[i].value);
    });
  }
  byId("photo-divider").addEventListener("input", updatePhotoDivider);
}

/**
 * 載入使用者選的照片。
 * @param {File} file - 使用者選的檔案
 */
function loadPhoto(file) {
  if (file.type.indexOf("video/") === 0) {
    showStatus("photo-status", "這是影片，請改到「影片」頁。", "error");
    return;
  }
  const url = URL.createObjectURL(file);
  const picture = new Image();
  picture.addEventListener("load", function () {
    URL.revokeObjectURL(url);
    photoState.file = file;
    photoState.picture = picture;
    photoState.compressed = null;
    showOriginalPhoto();
  });
  picture.addEventListener("error", function () {
    URL.revokeObjectURL(url);
    showStatus("photo-status", "無法讀取「" + file.name + "」。請使用 JPG、PNG、WebP、AVIF、GIF 或 BMP。iPhone 的 HEIC 請先轉成 JPG。", "error");
  });
  picture.src = url;
}

/** 顯示原圖預覽，並清掉上一次的結果。 */
function showOriginalPhoto() {
  const picture = photoState.picture;
  const canvas = byId("photo-original");
  canvas.width = picture.naturalWidth;
  canvas.height = picture.naturalHeight;
  drawPhotoOnWhite(canvas, picture);

  setText("photo-caption", photoState.file.name + "，" + picture.naturalWidth + " x " +
    picture.naturalHeight + "，" + formatBytes(photoState.file.size));
  setVisible("photo-drop", false);
  setVisible("photo-viewer", true);
  setVisible("photo-results", false);
  setVisible("photo-info", true);
  showPhotoComparison(null);
  byId("photo-start").disabled = false;
  resetPhotoSteps();
  showStatus("photo-status", "", "info");
  setPhotoView("original");
}

/**
 * 把照片畫到 canvas。JPEG 沒有透明度，透明的地方先鋪白色。
 * @param {HTMLCanvasElement} canvas - 要畫在哪裡
 * @param {HTMLImageElement} picture - 照片
 */
function drawPhotoOnWhite(canvas, picture) {
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
}

/* ---------- 執行壓縮 ---------- */

/** 按下「壓縮照片」後執行，並處理按鈕與訊息。 */
function startPhotoCompression() {
  byId("photo-start").disabled = true;
  showStatus("photo-status", "壓縮中，大照片需要幾秒鐘。", "info");
  // 先讓瀏覽器把「壓縮中」畫出來，再開始計算
  setTimeout(function () {
    try {
      compressPhoto();
      showStatus("photo-status", "", "info");
    } catch (error) {
      showStatus("photo-status", "壓縮失敗：" + error.message, "error");
    }
    byId("photo-start").disabled = false;
  }, 50);
}

/** 真正的壓縮流程：縮放、壓縮、解壓縮、計算失真、顯示結果。 */
function compressPhoto() {
  // 依照設定縮放，取得要壓縮的像素
  const picture = photoState.picture;
  const maxSide = Number(byId("photo-size").value); // 0 代表原尺寸
  let scale = 1;
  const longSide = Math.max(picture.naturalWidth, picture.naturalHeight);
  if (maxSide > 0 && longSide > maxSide) {
    scale = maxSide / longSide;
  }
  const canvas = byId("photo-original");
  canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));
  drawPhotoOnWhite(canvas, picture);
  const original = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);

  // 壓縮
  const startTime = performance.now();
  const result = jpegEncode(original, {
    quality: Number(byId("photo-quality").value),
    halveChroma: byId("photo-chroma").value === "half"
  });
  const seconds = (performance.now() - startTime) / 1000;

  // 馬上解壓縮一次，和原圖比較，才能知道真正的失真
  const restored = jpegDecode(result.bytes);
  const counter = createDistortionCounter();
  distortionAddRgba(counter, original.data, restored.data);

  photoState.original = original;
  photoState.compressed = result.bytes;
  drawRestoredPhoto(restored);
  drawPhotoError(original, restored);
  showPhotoNumbers(result, distortionSummary(counter), seconds);
  setVisible("photo-results", true);
  setPhotoView("restored");
}

/* ---------- 檢視方式 ---------- */

/**
 * 切換檢視方式。
 * @param {string} view - original 原圖、restored 壓縮後、compare 左右對照、error 誤差圖
 */
function setPhotoView(view) {
  photoState.view = view;
  const hasResult = photoState.compressed !== null;
  const buttons = document.querySelectorAll("#photo-views button");
  for (let i = 0; i < buttons.length; i += 1) {
    buttons[i].setAttribute("aria-pressed", String(buttons[i].value === view));
    buttons[i].disabled = !hasResult && buttons[i].value !== "original";
  }
  byId("photo-original").hidden = view === "restored" || view === "error";
  byId("photo-restored").hidden = view !== "restored" && view !== "compare";
  byId("photo-error").hidden = view !== "error";
  byId("photo-divider-row").hidden = view !== "compare";
  byId("photo-frame").classList.toggle("comparing", view === "compare");
  updatePhotoDivider();
}

/** 左右對照時，壓縮後的圖疊在原圖上，只露出分隔線右邊的部分。 */
function updatePhotoDivider() {
  const percent = byId("photo-divider").value;
  let clip = "none";
  if (photoState.view === "compare") {
    clip = "inset(0 0 0 " + percent + "%)";
  }
  byId("photo-restored").style.clipPath = clip;
  byId("photo-line").style.left = percent + "%";
}

/**
 * 畫出壓縮後的樣子。
 * @param {Object} restored - 還原後的影像 { width, height, data }
 */
function drawRestoredPhoto(restored) {
  const canvas = byId("photo-restored");
  canvas.width = restored.width;
  canvas.height = restored.height;
  const image = new ImageData(restored.data, restored.width, restored.height);
  canvas.getContext("2d").putImageData(image, 0, 0);
}

/**
 * 畫出誤差圖：每個像素前後相差多少，越亮代表失真越大。
 * 取 R、G、B 三個誤差中最大的一個，並放大 8 倍才看得清楚。
 * @param {Object} original - 原始影像 { width, height, data }
 * @param {Object} restored - 還原後的影像 { width, height, data }
 */
function drawPhotoError(original, restored) {
  const canvas = byId("photo-error");
  canvas.width = original.width;
  canvas.height = original.height;
  const image = new ImageData(original.width, original.height);
  for (let i = 0; i < image.data.length; i += 4) {
    let largest = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const error = Math.abs(original.data[i + channel] - restored.data[i + channel]);
      largest = Math.max(largest, error);
    }
    image.data[i] = largest * 8;
    image.data[i + 1] = largest * 8;
    image.data[i + 2] = largest * 8;
    image.data[i + 3] = 255;
  }
  canvas.getContext("2d").putImageData(image, 0, 0);
}

/* ---------- 結果 ---------- */

/**
 * 填入 8 個數值方塊與四個步驟的統計。
 * @param {Object} result - jpegEncode 的結果
 * @param {Object} distortion - 失真數值，由 distortionSummary 取得
 * @param {number} seconds - 壓縮花了幾秒
 */
function showPhotoNumbers(result, distortion, seconds) {
  const original = photoState.original;
  const fileSize = result.bytes.length;

  showCompressionNumbers("photo", photoState.file.size, fileSize, "");
  setText("photo-distortion", formatPercent(distortion.distortionPercent));
  setText("photo-psnr", formatDecibel(distortion.psnr));
  setText("photo-mse", distortion.mse.toFixed(2));
  setText("photo-snr", formatDecibel(distortion.snr));
  setText("photo-zero", result.stats.zeroPercent.toFixed(1) + "%");
  setText("photo-time", seconds.toFixed(2) + " 秒");
  showPhotoComparison({
    size: fileSize,
    width: original.width,
    height: original.height,
    chroma: byId("photo-chroma").value,
    quality: byId("photo-quality").value
  });

  setText("photo-step-1", "要存的數字剩下 " + result.stats.sampleKeptPercent.toFixed(0) + "%");
  setText("photo-step-2", result.stats.blockCount.toLocaleString() + " 個方塊");
  setText("photo-step-3", result.stats.zeroPercent.toFixed(1) + "% 的係數變成 0");
  setText("photo-step-4", formatBytes(fileSize));
}

/**
 * 顯示原始檔案與壓縮後的對比。
 * @param {Object|null} output - 壓縮後的資訊；null 代表還沒壓縮，先只顯示原始檔案
 */
function showPhotoComparison(output) {
  const file = photoState.file;
  const width = photoState.picture.naturalWidth;
  const height = photoState.picture.naturalHeight;
  const pixels = width * height;
  const before = {
    name: file.name,
    size: file.size,
    sizeLabel: "原始檔案",
    items: [
      ["檔案大小", formatBytes(file.size)],
      ["尺寸", width + " x " + height],
      ["格式", formatFileType(file)],
      ["每像素位元數", (file.size * 8 / pixels).toFixed(2)]
    ]
  };
  if (output === null) {
    showFileCompare("photo", before, null);
    return;
  }

  const outputPixels = output.width * output.height;
  let sampling = "4:4:4";
  if (output.chroma === "half") {
    sampling = "4:2:0";
  }
  let sizeChange = "尺寸不變";
  if (output.width !== width || output.height !== height) {
    sizeChange = "像素" + formatChange(pixels, outputPixels);
  }
  showFileCompare("photo", before, {
    name: baseName(file.name) + "_壓縮.jpg",
    size: output.size,
    items: [
      ["檔案大小", formatBytes(output.size), formatChange(file.size, output.size)],
      ["尺寸", output.width + " x " + output.height, sizeChange],
      ["格式", "JPEG", "品質 " + output.quality + "，" + sampling],
      ["每像素位元數", (output.size * 8 / outputPixels).toFixed(2),
        formatChange(file.size / pixels, output.size / outputPixels)]
    ]
  });
}

/** 清空四個步驟的統計。 */
function resetPhotoSteps() {
  for (let i = 1; i <= 4; i += 1) {
    setText("photo-step-" + i, "");
  }
}
