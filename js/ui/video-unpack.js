/**
 * @file video-unpack.js - 影片解壓縮的畫面
 *
 * 流程：上傳 .mp4 -> mp4Read -> 逐幀 h264DecodeFrame -> 解開聲音 -> 播放或下載成 AVI。
 * 還原的畫面沒有壓縮，瀏覽器不能直接播放，所以這裡自己計時，一幀一幀畫到 canvas。
 */

/* ---------- 打開與還原 ---------- */

/** 影片解壓縮畫面目前的狀態 */
const videoUnpackState = {
  file: null,       // 使用者上傳的 .mp4
  clip: null,       // 解開的畫面 { width, height, fps, frames }
  sound: null,      // 解開的聲音，見 audio-copy.js 的 audioDecodeFile
  runId: 0,         // 每次開新檔案就加 1，讓舊的工作知道自己該停
  frameIndex: 0,    // 目前顯示第幾幀
  timer: 0          // 播放用的計時器，0 代表沒有在播放
};

/** 網站啟動時執行一次，設定每個按鈕要做的事。 */
function setupVideoUnpack() {
  setupFileDrop("video-unpack-stage", "video-unpack-input", unpackVideoFile);
  byId("video-unpack-replace").addEventListener("click", function () {
    byId("video-unpack-input").click();
  });
  byId("video-unpack-play").addEventListener("click", toggleUnpackPlayback);
  setupUnpackSound();
  byId("video-unpack-seek").addEventListener("input", function () {
    stopUnpackPlayback();
    showUnpackFrame(Number(byId("video-unpack-seek").value));
  });
  byId("video-unpack-download").addEventListener("click", function () {
    const clip = videoUnpackState.clip;
    let pcm = null;
    if (videoUnpackState.sound.state === "ready") {
      pcm = audioToPcm(videoUnpackState.sound, clip.frames.length / clip.fps);
    }
    const parts = aviWrite(clip, pcm);
    saveFile(new Blob(parts, { type: "video/x-msvideo" }),
      baseName(videoUnpackState.file.name) + "_還原.avi", "video-unpack-status");
  });
}

/**
 * 檢查檔案種類，正確才解壓縮。
 * @param {File} file - 使用者選的檔案
 */
function unpackVideoFile(file) {
  stopUnpackPlayback();
  videoUnpackState.runId += 1;
  const runId = videoUnpackState.runId;
  setVisible("video-unpack-progress-row", false);
  showStatus("video-unpack-status", "解壓縮中。", "info");
  file.arrayBuffer().then(function (buffer) {
    if (runId !== videoUnpackState.runId) {
      return;
    }
    const bytes = new Uint8Array(buffer);
    const kind = detectCompressedKind(bytes);
    if (kind === "jpeg") {
      showStatus("video-unpack-status", "這是照片，請到「照片」的「解壓縮」打開。", "error");
      return;
    }
    if (kind !== "mp4") {
      showStatus("video-unpack-status", "這裡只能解開 H.264（.mp4）檔案。", "error");
      return;
    }
    try {
      decodeVideo(file, bytes, runId);
    } catch (error) {
      showVideoUnpackError(error);
    }
  });
}

/**
 * 顯示無法解壓縮的原因。
 * @param {Error} error - 錯誤
 */
function showVideoUnpackError(error) {
  setVisible("video-unpack-progress-row", false);
  showStatus("video-unpack-status", "無法解壓縮：" + error.message, "error");
}

/**
 * 逐幀解開畫面，最後再解開聲音。
 * @param {File} file - 使用者選的檔案
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} runId - 這次工作的編號，用來判斷使用者是不是已經換了檔案
 */
function decodeVideo(file, bytes, runId) {
  const container = mp4Read(bytes);
  const decoder = h264CreateDecoder(container.sps, container.pps);
  const width = decoder.sps.width;
  const height = decoder.sps.height;
  const total = container.nals.length;
  const restoredSize = width * height * 1.5 * total; // YUV 4:2:0，每個像素 1.5 bytes
  if (restoredSize > 1200 * 1024 * 1024) {
    throw new Error("還原後會超過 1.2 GB，請用較短或較小的影片。");
  }

  const frames = [];
  const startTime = performance.now();
  setVisible("video-unpack-progress-row", true);
  byId("video-unpack-progress").max = total;

  // 解開幾幀後先讓出時間，網頁才不會停住
  function decodeSome() {
    if (runId !== videoUnpackState.runId) {
      return; // 使用者已經換了檔案
    }
    try {
      // 每輪最多算 40 毫秒，讓畫面保持反應
      const deadline = performance.now() + 40;
      while (frames.length < total && performance.now() < deadline) {
        const picture = h264DecodeFrame(decoder, container.nals[frames.length]);
        frames.push(h264CropPicture(picture, width, height));
      }
    } catch (error) {
      showVideoUnpackError(error);
      return;
    }
    byId("video-unpack-progress").value = frames.length;
    if (frames.length < total) {
      setTimeout(decodeSome, 0);
      return;
    }

    const seconds = (performance.now() - startTime) / 1000;
    const clip = { width: width, height: height, fps: container.fps, frames: frames };
    audioDecodeFile(file, function (sound) {
      if (runId === videoUnpackState.runId) {
        setVisible("video-unpack-progress-row", false);
        videoUnpackState.file = file;
        videoUnpackState.clip = clip;
        videoUnpackState.sound = sound;
        showUnpackedVideo(bytes.length, restoredSize, seconds);
      }
    });
  }
  decodeSome();
}

/**
 * 顯示結果。所有畫面還原後的大小，再加上聲音就是全部。
 * @param {number} compressedSize - 壓縮檔大小（byte）
 * @param {number} pictureSize - 所有畫面還原後的大小（byte）
 * @param {number} seconds - 解壓縮花了幾秒
 */
function showUnpackedVideo(compressedSize, pictureSize, seconds) {
  const clip = videoUnpackState.clip;
  const sound = videoUnpackState.sound;
  const length = clip.frames.length / clip.fps;
  let detail = clip.width + " x " + clip.height + "，" + clip.frames.length + " 幀，每秒 " + formatFps(clip.fps) + " 幀";
  let restoredSize = pictureSize;
  let sizeNote = "未壓縮的畫面（YUV 4:2:0，每個像素 1.5 bytes）";
  if (sound.state === "ready") {
    const channels = Math.min(2, sound.buffer.numberOfChannels);
    restoredSize += Math.round(length * sound.buffer.sampleRate) * channels * 2; // 每個樣本 2 bytes
    detail += "，聲音 " + sound.codec;
    sizeNote = "未壓縮的畫面（YUV 4:2:0）與聲音（PCM）";
  }

  byId("video-unpack-canvas").width = clip.width;
  byId("video-unpack-canvas").height = clip.height;
  byId("video-unpack-seek").max = clip.frames.length - 1;
  setVisible("video-unpack-volume-row", sound.state === "ready");
  setText("video-unpack-after-note", sizeNote);
  showUnpackNumbers("video-unpack", {
    fileName: videoUnpackState.file.name,
    detail: detail,
    compressedSize: compressedSize,
    restoredSize: restoredSize,
    seconds: seconds
  });
  if (sound.state === "failed") {
    showStatus("video-unpack-status", "畫面已還原，但這個瀏覽器解不開檔案裡的聲音。", "info");
  }
  showUnpackFrame(0);
}

/* ---------- 播放畫面 ---------- */

/**
 * 畫出一幀，並更新拖桿與文字。
 * @param {number} index - 第幾幀，從 0 開始
 */
function showUnpackFrame(index) {
  const clip = videoUnpackState.clip;
  const canvas = byId("video-unpack-canvas");
  const context = canvas.getContext("2d");
  const image = context.createImageData(clip.width, clip.height);
  h264PlanesToRgba(clip.frames[index], clip.width, clip.height, image.data);
  context.putImageData(image, 0, 0);
  videoUnpackState.frameIndex = index;
  byId("video-unpack-seek").value = index;
  setText("video-unpack-frame", (index + 1) + " / " + clip.frames.length + " 幀");
}

/** 播放或暫停。 */
function toggleUnpackPlayback() {
  if (videoUnpackState.timer !== 0) {
    stopUnpackPlayback();
    return;
  }
  const clip = videoUnpackState.clip;
  let firstFrame = videoUnpackState.frameIndex;
  if (firstFrame === clip.frames.length - 1) {
    firstFrame = 0; // 已經在結尾，從頭開始
  }
  startUnpackSound(firstFrame / clip.fps);
  const startTime = unpackClock();
  setText("video-unpack-play", "暫停");
  videoUnpackState.timer = setInterval(function () {
    // 依照經過的時間決定該顯示哪一幀，電腦慢時會自動跳幀
    const passed = Math.floor((unpackClock() - startTime) * clip.fps);
    const index = Math.min(firstFrame + passed, clip.frames.length - 1);
    if (index !== videoUnpackState.frameIndex) {
      showUnpackFrame(index);
    }
    if (firstFrame + passed >= clip.frames.length) {
      stopUnpackPlayback(); // 最後一幀也播完了
    }
  }, 1000 / clip.fps / 2);
}

/** 停止播放畫面與聲音。 */
function stopUnpackPlayback() {
  if (videoUnpackState.timer !== 0) {
    clearInterval(videoUnpackState.timer);
    videoUnpackState.timer = 0;
  }
  stopUnpackSound();
  setText("video-unpack-play", "播放");
}

/* ---------- 播放聲音 ---------- */

/** 解壓縮畫面的聲音播放狀態 */
const videoUnpackSound = {
  context: null, // 瀏覽器的聲音播放環境，第一次播放時才建立
  volume: null,  // 控制音量的節點
  source: null   // 正在播放的聲音；null 代表沒有在播放
};

/** 設定音量拖桿。 */
function setupUnpackSound() {
  const slider = byId("video-unpack-volume");
  slider.addEventListener("input", function () {
    setText("video-unpack-volume-value", slider.value + "%");
    if (videoUnpackSound.volume !== null) {
      videoUnpackSound.volume.gain.value = Number(slider.value) / 100;
    }
  });
}

/**
 * 開始播放聲音。沒有聲音時什麼都不做。
 * @param {number} startTime - 從影片的第幾秒開始
 */
function startUnpackSound(startTime) {
  const sound = videoUnpackState.sound;
  if (sound.state !== "ready") {
    return;
  }
  if (videoUnpackSound.context === null) {
    const created = new AudioContext();
    videoUnpackSound.context = created;
    videoUnpackSound.volume = created.createGain();
    videoUnpackSound.volume.connect(created.destination);
  }
  const context = videoUnpackSound.context;
  context.resume();
  videoUnpackSound.volume.gain.value = Number(byId("video-unpack-volume").value) / 100;

  const source = context.createBufferSource();
  source.buffer = sound.buffer;
  source.connect(videoUnpackSound.volume);
  const position = startTime - sound.delay; // 要從聲音的第幾秒開始
  if (position >= 0) {
    source.start(0, position);
  } else {
    source.start(context.currentTime - position); // 聲音還沒開始，先等一下
  }
  videoUnpackSound.source = source;
}

/** 停止聲音。 */
function stopUnpackSound() {
  if (videoUnpackSound.source !== null) {
    videoUnpackSound.source.stop();
    videoUnpackSound.source = null;
  }
}

/**
 * 播放用的時鐘。有聲音時以聲音的時間為準，畫面才會和聲音對齊。
 * @returns {number} 目前的時間（秒）
 */
function unpackClock() {
  if (videoUnpackSound.source !== null) {
    return videoUnpackSound.context.currentTime;
  }
  return performance.now() / 1000;
}
