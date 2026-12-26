/**
 * @file page-tools.js - 四個畫面共用的網頁工具
 *
 * 找元素、把數字變成文字、拖曳上傳、判斷檔案格式、下載，以及顯示結果方塊與對比區。
 * 只有 js/ui/ 與 js/main.js 會碰到網頁元素，其他資料夾只做計算。
 */

/* ---------- 網頁元素 ---------- */

/**
 * 用 id 找到網頁元素。
 * @param {string} id - 元素的 id
 * @returns {HTMLElement} 網頁元素
 */
function byId(id) {
  return document.getElementById(id);
}

/**
 * 改變元素的文字。
 * @param {string} id - 元素的 id
 * @param {string} text - 要顯示的文字
 */
function setText(id, text) {
  byId(id).textContent = text;
}

/**
 * 顯示或隱藏元素。
 * @param {string} id - 元素的 id
 * @param {boolean} isVisible - true 顯示，false 隱藏
 */
function setVisible(id, isVisible) {
  byId(id).hidden = !isVisible;
}

/**
 * 在狀態區塊顯示訊息，空字串代表隱藏。
 * @param {string} id - 元素的 id
 * @param {string} text - 訊息
 * @param {string} kind - "info" 一般訊息，"error" 錯誤
 */
function showStatus(id, text, kind) {
  const element = byId(id);
  element.textContent = text;
  element.className = "status " + kind;
  element.hidden = text === "";
}

/* ---------- 數字變成文字 ---------- */

/**
 * 把檔案大小變成文字，例如 12.3 KB。
 * @param {number} bytes - 檔案大小（byte）
 * @returns {string} 文字
 */
function formatBytes(bytes) {
  if (bytes < 1024) {
    return bytes + " B";
  }
  if (bytes < 1024 * 1024) {
    return (bytes / 1024).toFixed(1) + " KB";
  }
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

/**
 * 把分貝變成文字，PSNR 與 SNR 使用。
 * @param {number} value - 分貝
 * @returns {string} 文字
 */
function formatDecibel(value) {
  if (value === Infinity) {
    return "無限大（完全相同）";
  }
  if (Number.isNaN(value)) {
    return "無法計算";
  }
  return value.toFixed(2) + " dB";
}

/**
 * 把百分比變成文字。
 * @param {number} value - 百分比
 * @returns {string} 文字
 */
function formatPercent(value) {
  if (Number.isNaN(value)) {
    return "無法計算";
  }
  if (value > 0 && value < 0.01) {
    return "小於 0.01%";
  }
  return value.toFixed(2) + "%";
}

/**
 * 把壓縮比變成文字，例如 9.67 : 1。
 * @param {number} value - 壓縮比
 * @returns {string} 文字
 */
function formatRatio(value) {
  if (value >= 100) {
    return value.toFixed(0) + " : 1";
  }
  return value.toFixed(2) + " : 1";
}

/**
 * 說明兩個數字的變化，例如「減少 89.7%」。
 * @param {number} before - 原本的數字
 * @param {number} after - 後來的數字
 * @returns {string} 文字
 */
function formatChange(before, after) {
  const percent = (after / before - 1) * 100;
  if (Math.abs(percent) < 0.05) {
    return "不變";
  }
  if (percent < 0) {
    return "減少 " + (-percent).toFixed(1) + "%";
  }
  return "增加 " + percent.toFixed(1) + "%";
}

/**
 * 把每秒幀數變成文字，最多兩位小數。
 * @param {number} fps - 每秒幀數
 * @returns {string} 文字
 */
function formatFps(fps) {
  return String(Math.round(fps * 100) / 100);
}

/**
 * 算出 part 占 total 的百分比。
 * @param {number} part - 其中一部分
 * @param {number} total - 全部
 * @returns {string} 文字
 */
function percentOf(part, total) {
  return ((part / total) * 100).toFixed(1) + "%";
}

/* ---------- 上傳 ---------- */

/**
 * 設定拖曳與選擇檔案，選到檔案後呼叫 onFile(file)。
 * @param {string} areaId - 可以放開檔案的區域
 * @param {string} inputId - 裡面的檔案選擇欄位
 * @param {function} onFile - 選到檔案後呼叫的函式
 */
function setupFileDrop(areaId, inputId, onFile) {
  const area = byId(areaId);
  const input = byId(inputId);
  let dragDepth = 0; // 滑過子元素也會觸發進出事件，用計數判斷是否真的離開

  input.addEventListener("change", function () {
    if (input.files.length > 0) {
      onFile(input.files[0]);
    }
    input.value = ""; // 清空後，再選同一個檔案也會觸發
  });
  area.addEventListener("dragenter", function (event) {
    event.preventDefault();
    dragDepth += 1;
    area.classList.add("dragging");
  });
  area.addEventListener("dragover", function (event) {
    event.preventDefault(); // 必須阻止預設行為，瀏覽器才允許放開
  });
  area.addEventListener("dragleave", function () {
    dragDepth -= 1;
    if (dragDepth <= 0) {
      dragDepth = 0;
      area.classList.remove("dragging");
    }
  });
  area.addEventListener("drop", function (event) {
    event.preventDefault();
    dragDepth = 0;
    area.classList.remove("dragging");
    if (event.dataTransfer.files.length > 0) {
      onFile(event.dataTransfer.files[0]);
    }
  });
}

/** 檔案放在上傳區以外時，避免瀏覽器離開網頁直接打開它。 */
function preventStrayDrops() {
  window.addEventListener("dragover", function (event) {
    event.preventDefault();
  });
  window.addEventListener("drop", function (event) {
    event.preventDefault();
  });
}

/* ---------- 判斷檔案格式 ---------- */

/** 瀏覽器回報的類型名稱中，和常見說法不同的幾種 */
const FILE_TYPE_NAMES = {
  "QUICKTIME": "MOV", "MATROSKA": "MKV", "X-MATROSKA": "MKV",
  "SVG+XML": "SVG", "X-ICON": "ICO", "VND.MICROSOFT.ICON": "ICO"
};

/**
 * 取出格式名稱，例如 image/png 變成 PNG。
 * 有些電腦不會回報類型，這時改用副檔名。
 * @param {File} file - 使用者選的檔案
 * @returns {string} 格式名稱
 */
function formatFileType(file) {
  const slash = file.type.indexOf("/");
  if (slash >= 0) {
    const name = file.type.slice(slash + 1).toUpperCase();
    if (FILE_TYPE_NAMES[name] !== undefined) {
      return FILE_TYPE_NAMES[name];
    }
    return name;
  }
  const dot = file.name.lastIndexOf(".");
  if (dot >= 0) {
    return file.name.slice(dot + 1).toUpperCase();
  }
  return "未知";
}

/**
 * 看檔案開頭判斷種類，不只看副檔名。
 * @param {Uint8Array} bytes - 檔案內容
 * @returns {string} "jpeg"、"mp4" 或 "unknown"
 */
function detectCompressedKind(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "jpeg";
  }
  if (bytes.length > 8 && mp4ReadName(bytes, 4) === "ftyp") {
    return "mp4";
  }
  return "unknown";
}

/* ---------- 下載 ---------- */

/**
 * 去掉副檔名，用來組出下載的檔名。
 * @param {string} fileName - 檔名
 * @returns {string} 沒有副檔名的檔名
 */
function baseName(fileName) {
  const dot = fileName.lastIndexOf(".");
  if (dot > 0) {
    return fileName.slice(0, dot);
  }
  return fileName;
}

/**
 * 下載一個檔案。一般情況用 <a download>；
 * 如果網頁放在 claude.ai 上，瀏覽器會擋住一般下載，改用該平台提供的下載功能。
 * @param {Blob} blob - 檔案內容
 * @param {string} fileName - 檔名
 * @param {string} statusId - 顯示訊息的元素 id
 */
function saveFile(blob, fileName, statusId) {
  if (window.claude !== undefined && window.claude.use !== undefined) {
    saveFileOnClaude(blob, fileName, statusId);
    return;
  }
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () {
    URL.revokeObjectURL(url);
  }, 60000);
}

/**
 * 使用 claude.ai 提供的下載功能。
 * @param {Blob} blob - 檔案內容
 * @param {string} fileName - 檔名
 * @param {string} statusId - 顯示訊息的元素 id
 */
function saveFileOnClaude(blob, fileName, statusId) {
  if (fileName.slice(-4) === ".avi") {
    showStatus(statusId, "線上預覽版不能下載 AVI。請在自己的電腦打開專案裡的 index.html，就能下載。", "error");
    return;
  }
  window.claude.use("downloads").then(function (downloads) {
    if (downloads === null) {
      showStatus(statusId, "這個檢視方式不能下載。請在自己的電腦打開專案裡的 index.html。", "error");
      return;
    }
    downloads.save({ filename: fileName, data: blob }).then(function () {
      showStatus(statusId, "已儲存 " + fileName, "info");
    }, function (error) {
      if (error.code !== "declined") {
        showStatus(statusId, "無法下載：" + error.message, "error");
      }
    });
  });
}

/* ---------- 結果數值與對比 ---------- */

/**
 * 填入壓縮比與壓縮率的方塊，並列出算式。
 * @param {string} prefix - 元素 id 的開頭，例如 "photo" 或 "video"
 * @param {number} originalBytes - 原檔案大小（byte）
 * @param {number} compressedBytes - 壓縮後檔案大小（byte）
 * @param {string} sizeNote - 接在算式後面的提示，例如「，含聲音」；沒有時傳空字串
 */
function showCompressionNumbers(prefix, originalBytes, compressedBytes, sizeNote) {
  const compression = compressionSummary(originalBytes, compressedBytes);
  const before = formatBytes(originalBytes);
  const after = formatBytes(compressedBytes);
  setText(prefix + "-ratio", formatRatio(compression.ratio));
  setText(prefix + "-ratio-note", before + " ÷ " + after + sizeNote);
  setText(prefix + "-rate", formatPercent(compression.ratePercent));
  if (compression.ratePercent >= 0) {
    setText(prefix + "-rate-note", "(1 − " + after + " ÷ " + before + ") × 100" + sizeNote);
  } else {
    setText(prefix + "-rate-note", "負數代表檔案變大，通常是原檔已經壓縮過" + sizeNote);
  }
}

/**
 * 顯示解壓縮的數值。
 * @param {string} prefix - 元素 id 的開頭，例如 "photo" 或 "video"
 * @param {Object} result - { fileName, detail, compressedSize, restoredSize, seconds }
 */
function showUnpackNumbers(prefix, result) {
  setVisible(prefix + "-drop", false);
  setVisible(prefix + "-viewer", true);
  setVisible(prefix + "-results", true);
  setText(prefix + "-caption", result.fileName + "，" + result.detail + "，" + formatBytes(result.compressedSize));
  setText(prefix + "-before", formatBytes(result.compressedSize));
  setText(prefix + "-after", formatBytes(result.restoredSize));
  setText(prefix + "-grow", (result.restoredSize / result.compressedSize).toFixed(1) + " 倍");
  setText(prefix + "-time", result.seconds.toFixed(2) + " 秒");
  showStatus(prefix + "-status", "", "info");
}

/**
 * 顯示對比區。items 的每一項是 [項目, 內容] 或 [項目, 內容, 變化說明]。
 * @param {string} prefix - 元素 id 的開頭，例如 "photo" 或 "video"
 * @param {Object} before - 原始檔案 { name, size, sizeLabel, items }
 * @param {Object|null} after - 壓縮後，格式相同；null 代表還沒壓縮
 */
function showFileCompare(prefix, before, after) {
  setText(prefix + "-before-name", before.name);
  fillFileItems(prefix + "-before-items", before.items);
  setVisible(prefix + "-bars", after !== null);
  setVisible(prefix + "-waiting", after === null);
  setVisible(prefix + "-after-items", after !== null);
  setText(prefix + "-after-name", "");
  if (after === null) {
    return;
  }

  setText(prefix + "-after-name", after.name);
  fillFileItems(prefix + "-after-items", after.items);

  // 兩條長條依照檔案大小的比例顯示，較大的那一條最長。
  // 這裡只提供 0 到 1 的比例，實際寬度由 style.css 計算，好在後方留位置放數值
  const largest = Math.max(before.size, after.size);
  byId(prefix + "-before-bar").style.setProperty("--share", before.size / largest);
  byId(prefix + "-after-bar").style.setProperty("--share", after.size / largest);
  setText(prefix + "-before-label", before.sizeLabel);
  setText(prefix + "-before-size", formatBytes(before.size));
  setText(prefix + "-after-size", formatBytes(after.size));
}

/**
 * 把項目填進列表。檔名等文字來自使用者，所以一律用 textContent，不當成 HTML。
 * @param {string} listId - 列表的 id
 * @param {Array[]} items - 要顯示的項目
 */
function fillFileItems(listId, items) {
  const list = byId(listId);
  list.textContent = "";
  for (let i = 0; i < items.length; i += 1) {
    const row = document.createElement("div");
    const label = document.createElement("dt");
    const value = document.createElement("dd");
    label.textContent = items[i][0];
    value.textContent = items[i][1];
    if (items[i].length > 2 && items[i][2] !== "") {
      const change = document.createElement("small");
      change.textContent = items[i][2];
      value.appendChild(change);
    }
    row.appendChild(label);
    row.appendChild(value);
    list.appendChild(row);
  }
}
