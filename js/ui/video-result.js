/**
 * @file video-result.js - 影片壓縮的畫面：結果的檢視、音量與數值
 *
 * 檢視方式有原影片、壓縮後、兩邊一起。兩邊一起播放時只播壓縮後的聲音，避免重疊成回音。
 */

/* ---------- 檢視方式 ---------- */

/**
 * 壓縮完成後，載入結果並切換到「壓縮後」。
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 */
function showCompressedVideo(plan) {
  if (videoState.compressedUrl !== "") {
    URL.revokeObjectURL(videoState.compressedUrl);
  }
  videoState.compressedUrl = URL.createObjectURL(new Blob([videoState.compressed], { type: "video/mp4" }));
  byId("video-restored").src = videoState.compressedUrl;
  videoState.compareStart = plan.startTime;
  byId("video-original").currentTime = plan.startTime;
  setVisible("video-results", true);
  showStatus("video-status", "", "info");
  setVideoView("restored");
}

/** 網站啟動時執行一次，設定檢視與同時播放按鈕。 */
function setupVideoView() {
  const buttons = document.querySelectorAll("#video-views button");
  for (let i = 0; i < buttons.length; i += 1) {
    buttons[i].addEventListener("click", function () {
      alignVideos();
      setVideoView(buttons[i].value);
    });
  }

  byId("video-play").addEventListener("click", toggleBothVideos);
  const original = byId("video-original");
  const restored = byId("video-restored");
  restored.addEventListener("play", updatePlayButton);
  restored.addEventListener("pause", updatePlayButton);
  restored.addEventListener("ended", function () {
    if (videoState.view === "both") {
      original.pause(); // 原影片可能比較長，壓縮的這一段播完就一起停
    }
  });
}

/**
 * 切換檢視方式。
 * @param {string} view - original 原影片、restored 壓縮後、both 兩邊一起
 */
function setVideoView(view) {
  videoState.view = view;
  byId("video-original").pause();
  byId("video-restored").pause();

  const hasResult = videoState.compressed !== null;
  const buttons = document.querySelectorAll("#video-views button");
  for (let i = 0; i < buttons.length; i += 1) {
    buttons[i].setAttribute("aria-pressed", String(buttons[i].value === view));
    buttons[i].disabled = !hasResult && buttons[i].value !== "original";
  }
  setVisible("video-before", view !== "restored");
  setVisible("video-after", view !== "original");
  setVisible("video-play", view === "both");
  byId("video-pair").classList.toggle("both", view === "both");
  updatePlayButton();
}

/** 切換檢視前，讓兩支影片停在同一個畫面，才方便比較。 */
function alignVideos() {
  if (videoState.compressed === null) {
    return;
  }
  const original = byId("video-original");
  const restored = byId("video-restored");
  if (videoState.view === "original") {
    // 壓縮後的影片可能只有其中一段，超出範圍時停在開頭或結尾
    const time = original.currentTime - videoState.compareStart;
    restored.currentTime = Math.max(0, Math.min(time, restored.duration));
  } else {
    original.currentTime = videoState.compareStart + restored.currentTime;
  }
}

/** 兩支影片從同一個畫面開始一起播放，再按一次就一起暫停。 */
function toggleBothVideos() {
  const original = byId("video-original");
  const restored = byId("video-restored");
  if (!restored.paused) {
    original.pause();
    restored.pause();
    return;
  }
  if (restored.ended) {
    restored.currentTime = 0;
  }
  original.currentTime = videoState.compareStart + restored.currentTime;
  original.play();
  restored.play();
}

/** 按鈕文字跟著播放狀態改變。 */
function updatePlayButton() {
  if (byId("video-restored").paused) {
    setText("video-play", "同時播放");
  } else {
    setText("video-play", "同時暫停");
  }
}

/* ---------- 音量 ---------- */

/** 音量拖桿同時控制兩支影片，也和影片自己的音量按鈕保持一致。 */
function setupVideoSound() {
  const players = [byId("video-original"), byId("video-restored")];
  const slider = byId("video-volume");

  slider.addEventListener("input", function () {
    for (let i = 0; i < players.length; i += 1) {
      players[i].volume = Number(slider.value) / 100;
      players[i].muted = false;
    }
    videoState.isAutoMuted = false;
    updateVideoMuting();
  });

  for (let i = 0; i < players.length; i += 1) {
    const player = players[i];
    const other = players[1 - i];
    player.addEventListener("volumechange", function () {
      other.volume = player.volume;
      slider.value = Math.round(player.volume * 100);
      setText("video-volume-value", slider.value + "%");
    });
    player.addEventListener("play", updateVideoMuting);
    player.addEventListener("pause", updateVideoMuting);
  }
}

/**
 * 兩支一起播放時，同樣的聲音會重疊成回音，所以先把原影片靜音，
 * 只播壓縮後影片的聲音；停下來後再恢復。
 */
function updateVideoMuting() {
  const original = byId("video-original");
  const restored = byId("video-restored");
  const isBothPlaying = !original.paused && !restored.paused && videoState.copiedAudio !== null;
  if (isBothPlaying && !original.muted) {
    original.muted = true;
    videoState.isAutoMuted = true;
  } else if (!isBothPlaying && videoState.isAutoMuted) {
    original.muted = false;
    videoState.isAutoMuted = false;
  }
}

/* ---------- 數值與對比 ---------- */

/**
 * 填入 8 個數值方塊與四個步驟的統計。
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 * @param {Object} stats - 編碼器的統計數字
 * @param {Object} distortion - 失真數值，由 distortionSummary 取得
 * @param {number} seconds - 壓縮花了幾秒
 */
function showVideoNumbers(plan, stats, distortion, seconds) {
  const fileSize = videoState.compressed.length;
  const mbCount = stats.intraCount + stats.interCount + stats.skipCount;

  showSoundReminder();
  showCompressionNumbers("video", originalSizeOfSegment(plan), fileSize, soundSuffix());
  setText("video-distortion", formatPercent(distortion.distortionPercent));
  setText("video-psnr", formatDecibel(distortion.psnr));
  setText("video-mse", distortion.mse.toFixed(2));
  setText("video-snr", formatDecibel(distortion.snr));
  setText("video-types", stats.keyFrameCount + " / " + (stats.frameCount - stats.keyFrameCount));
  setText("video-time", seconds.toFixed(1) + " 秒");
  showVideoComparison({ size: fileSize, plan: plan });

  setText("video-step-1", "照抄 " + percentOf(stats.skipCount, mbCount) + "、動態補償 " +
    percentOf(stats.interCount, mbCount) + "、幀內 " + percentOf(stats.intraCount, mbCount));
  setText("video-step-2", mbCount.toLocaleString() + " 個 16x16 區塊");
  setText("video-step-3", percentOf(stats.coefficientCount - stats.nonZeroCount, stats.coefficientCount) +
    " 的係數變成 0");
  let soundSize = 0;
  if (videoState.copiedAudio !== null) {
    soundSize = videoState.copiedAudio.byteCount;
  }
  setText("video-step-4", "畫面共 " + formatBytes(fileSize - soundSize));
}

/** 說明哪些數值把聲音算進去了。 */
function showSoundReminder() {
  let text = "這支影片沒有聲音，所有數值都只計算畫面。";
  if (videoState.copiedAudio !== null) {
    text = "檔案大小、壓縮比、壓縮率與平均位元率都是用「含聲音」的檔案計算，其中聲音占 " +
      formatBytes(videoState.copiedAudio.byteCount) + "，直接複製、沒有再壓縮。失真率、PSNR、MSE、SNR 只計算畫面。";
  } else if (videoState.audio.state !== "none") {
    text = "原始檔案含聲音，但壓縮後沒有聲音，所以壓縮比與壓縮率會比實際高一點。失真率、PSNR、MSE、SNR 只計算畫面。";
  }
  setText("video-size-note", text);
}

/**
 * 接在數值後面的短提示。
 * @returns {string} 有聲音時是「，含聲音」，否則是空字串
 */
function soundSuffix() {
  if (videoState.copiedAudio !== null) {
    return "，含聲音";
  }
  return "";
}

/**
 * 顯示原始檔案與壓縮後的對比。
 * @param {Object|null} output - 壓縮後的資訊 { size, plan }；null 代表還沒壓縮，先只顯示原始檔案
 */
function showVideoComparison(output) {
  const file = videoState.file;
  const video = videoState.video;
  const info = videoState.info; // 不是 MP4 時是 null，查不到編碼與幀率
  let format = formatFileType(file);
  let fpsText = "無法得知";
  let frameText = "無法得知";
  let audioText = "無法得知";
  if (info !== null) {
    format += "，" + info.codec;
    if (info.fps > 0) {
      fpsText = formatFps(info.fps);
      frameText = info.frameCount.toLocaleString();
    }
  }
  if (videoState.audio !== null) {
    audioText = videoState.audio.codec;
    if (videoState.audio.state === "none") {
      audioText = "沒有";
    }
  }
  const bitrate = file.size * 8 / 1000 / video.duration;
  const before = {
    name: file.name,
    size: file.size,
    sizeLabel: "原始檔案",
    items: [
      ["檔案大小", formatBytes(file.size)],
      ["尺寸", video.videoWidth + " x " + video.videoHeight],
      ["長度", video.duration.toFixed(1) + " 秒"],
      ["格式", format],
      ["每秒幀數", fpsText],
      ["總幀數", frameText],
      ["平均位元率", bitrate.toFixed(0) + " kbps"],
      ["聲音", audioText]
    ]
  };
  if (output === null) {
    showFileCompare("video", before, null);
    return;
  }

  const plan = output.plan;
  const duration = plan.frameCount / plan.fps;
  const outputBitrate = output.size * 8 / 1000 / duration;
  let lengthNote = "長度不變";
  let sizeNote = formatChange(file.size, output.size);
  if (isPartOfVideo(plan)) {
    before.size = originalSizeOfSegment(plan);
    before.sizeLabel = "原始檔案（其中 " + duration.toFixed(1) + " 秒，依時間比例換算）";
    lengthNote = "只壓縮其中一段";
    sizeNote = "以同樣長度計算，" + formatChange(before.size, output.size);
  }
  let dimensionNote = "尺寸不變";
  if (plan.width !== video.videoWidth || plan.height !== video.videoHeight) {
    dimensionNote = "像素" + formatChange(video.videoWidth * video.videoHeight, plan.width * plan.height);
  }
  let outputAudioText = "沒有";
  let audioNote = "";
  if (videoState.copiedAudio !== null) {
    outputAudioText = videoState.audio.codec;
    audioNote = "直接複製，" + formatBytes(videoState.copiedAudio.byteCount);
  }
  showFileCompare("video", before, {
    name: baseName(file.name) + "_壓縮.mp4",
    size: output.size,
    items: [
      ["檔案大小", formatBytes(output.size), sizeNote + soundSuffix()],
      ["尺寸", plan.width + " x " + plan.height, dimensionNote],
      ["長度", duration.toFixed(1) + " 秒", lengthNote],
      ["格式", "MP4，H.264", "QP " + byId("video-qp").value],
      ["每秒幀數", formatFps(plan.fps)],
      ["總幀數", plan.frameCount.toLocaleString(), "I 幀與 P 幀合計"],
      ["平均位元率", outputBitrate.toFixed(0) + " kbps", formatChange(bitrate, outputBitrate) + soundSuffix()],
      ["聲音", outputAudioText, audioNote]
    ]
  });
}

/** 清空四個步驟的統計。 */
function resetVideoSteps() {
  for (let i = 1; i <= 4; i += 1) {
    setText("video-step-" + i, "");
  }
}
