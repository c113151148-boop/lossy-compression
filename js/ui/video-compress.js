/**
 * @file video-compress.js - 影片壓縮的畫面：上傳、設定與執行壓縮
 *
 * 流程：上傳 -> 讀取聲音索引 -> 按下壓縮 -> 逐幀取出畫面 -> h264EncodeFrame
 *       -> 複製聲音 -> mp4Write -> 交給 video-result.js 顯示結果。
 * 瀏覽器負責播放原影片，這裡讓它跳到每一幀的時間，再把畫面畫到 canvas 取得像素。
 */

/* ---------- 按鈕與上傳 ---------- */

/** 影片壓縮畫面目前的狀態，video-result.js 也會使用 */
const videoState = {
  file: null,         // 使用者上傳的檔案
  fileUrl: "",        // 原影片的播放網址
  info: null,         // 從 MP4 目錄讀到的編碼、幀率等資訊
  audio: null,        // 原影片的聲音索引，見 audio-copy.js；null 代表還在讀取
  copiedAudio: null,  // 已經複製到壓縮後影片的聲音；null 代表沒有
  isAutoMuted: false, // 同時播放時，原影片是不是由程式暫時靜音
  view: "original",   // 目前的檢視方式，見 video-result.js 的 setVideoView
  compareStart: 0,    // 壓縮的這一段從原影片的第幾秒開始
  video: null,        // 用來取畫面的 <video>（不顯示在網頁上）
  task: null,         // 進行中的讀取工作，可以取消
  compressed: null,   // 壓縮後的 .mp4 內容
  compressedUrl: ""   // 壓縮後影片的播放網址
};

/** 網站啟動時執行一次，設定每個按鈕要做的事。 */
function setupVideoPage() {
  setupFileDrop("video-stage", "video-input", loadVideo);
  byId("video-sample").addEventListener("click", startSampleVideo);
  byId("video-replace").addEventListener("click", function () {
    byId("video-input").click();
  });
  byId("video-qp").addEventListener("input", function () {
    setText("video-qp-value", byId("video-qp").value);
  });
  const planFields = ["video-size", "video-fps", "video-from", "video-length"];
  for (let i = 0; i < planFields.length; i += 1) {
    byId(planFields[i]).addEventListener("input", showVideoPlan);
  }
  byId("video-form").addEventListener("submit", function (event) {
    event.preventDefault();
    startVideoCompression();
  });
  byId("video-cancel").addEventListener("click", cancelVideoCompression);
  setupVideoView();
  setupVideoSound();
  byId("video-download").addEventListener("click", function () {
    saveFile(new Blob([videoState.compressed], { type: "video/mp4" }),
      baseName(videoState.file.name) + "_壓縮.mp4", "video-status");
  });
  byId("video-to-unpack").addEventListener("click", function () {
    const name = baseName(videoState.file.name) + "_壓縮.mp4";
    showView("video-unpack");
    unpackVideoFile(new File([videoState.compressed], name, { type: "video/mp4" }));
  });
}

/** 產生並載入範例影片。 */
function startSampleVideo() {
  byId("video-sample").disabled = true;
  createSampleVideo(function (progress) {
    showStatus("video-status", "正在產生範例影片 " + Math.round(progress * 100) + "%", "info");
  }, function (file) {
    byId("video-sample").disabled = false;
    loadVideo(file);
  });
}

/**
 * 載入使用者選的影片。
 * @param {File} file - 使用者選的檔案
 */
function loadVideo(file) {
  if (file.type.indexOf("image/") === 0) {
    showStatus("video-status", "這是照片，請改到「照片」頁。", "error");
    return;
  }
  cancelVideoCompression();
  const url = URL.createObjectURL(file);
  showStatus("video-status", "讀取影片中。", "info");
  openVideoFile(url, function (video) {
    if (videoState.fileUrl !== "") {
      URL.revokeObjectURL(videoState.fileUrl);
    }
    videoState.file = file;
    videoState.fileUrl = url;
    videoState.video = video;
    videoState.info = null;
    videoState.audio = null;
    videoState.copiedAudio = null;
    videoState.compressed = null;
    showOriginalVideo();
    audioOpenTrack(file, function (audio) {
      if (videoState.file === file) {
        videoState.audio = audio;
        showOriginalSound();
      }
    });
    mp4ReadInfo(file, function (info) {
      // 讀取需要一點時間，確認使用者還沒換成別的檔案，也還沒開始顯示結果
      if (videoState.file === file && videoState.compressed === null) {
        videoState.info = info;
        showVideoComparison(null);
      }
    });
  }, function (message) {
    URL.revokeObjectURL(url);
    showStatus("video-status", message, "error");
  });
}

/** 顯示原影片預覽，並清掉上一次的結果。 */
function showOriginalVideo() {
  const video = videoState.video;
  byId("video-original").src = videoState.fileUrl;
  setText("video-caption", videoState.file.name + "，" + video.videoWidth + " x " + video.videoHeight +
    "，" + video.duration.toFixed(1) + " 秒，" + formatBytes(videoState.file.size));

  byId("video-from").value = 0;
  byId("video-from").max = Math.max(0, video.duration - 0.1).toFixed(1);
  byId("video-length").max = Math.max(0.1, video.duration).toFixed(1);
  byId("video-length").value = Math.min(10, video.duration).toFixed(1);

  setVisible("video-drop", false);
  setVisible("video-viewer", true);
  setVisible("video-volume-row", false);
  setVisible("video-results", false);
  setVisible("video-info", true);
  showVideoComparison(null);
  byId("video-start").disabled = true; // 等聲音的索引讀完才能開始
  setText("video-sound-note", "正在讀取聲音。");
  setVideoView("original");
  resetVideoSteps();
  showStatus("video-status", "", "info");
  showVideoPlan();
}

/** 聲音的索引讀完後，說明會怎麼處理，並允許開始壓縮。 */
function showOriginalSound() {
  const audio = videoState.audio;
  let note = "這支影片沒有聲音。";
  if (audio.state === "copy") {
    note = "聲音（" + audio.codec + "）會直接複製，不重新壓縮，音質不變。";
  } else if (audio.state === "unsupported") {
    note = "聲音是 " + audio.codec + " 格式，無法直接放進 MP4，壓縮後會沒有聲音。";
  } else if (audio.state === "unknown") {
    note = "讀不到這支影片的聲音，壓縮後會沒有聲音。";
  }
  setText("video-sound-note", note);
  setVisible("video-volume-row", audio.state !== "none");
  byId("video-start").disabled = false;
  showVideoComparison(null);
}

/* ---------- 設定 ---------- */

/**
 * 依設定算出輸出大小與幀數。
 * @returns {Object} { width, height, fps, startTime, frameCount }
 */
function createVideoPlan() {
  const video = videoState.video;
  const limit = Number(byId("video-size").value); // 短邊上限，0 代表原尺寸
  const shortSide = Math.min(video.videoWidth, video.videoHeight);
  let scale = 1;
  if (limit > 0 && shortSide > limit) {
    scale = limit / shortSide;
  }
  const fps = Number(byId("video-fps").value);
  let startTime = Number(byId("video-from").value);
  startTime = Math.max(0, Math.min(startTime, video.duration));
  let length = Number(byId("video-length").value);
  length = Math.max(0, Math.min(length, video.duration - startTime));
  return {
    // 顏色縮小一半儲存，所以長寬必須是偶數
    width: Math.max(16, Math.round(video.videoWidth * scale / 2) * 2),
    height: Math.max(16, Math.round(video.videoHeight * scale / 2) * 2),
    fps: fps,
    startTime: startTime,
    frameCount: Math.max(1, Math.round(length * fps))
  };
}

/** 在設定欄顯示將要壓縮的幀數與大小。 */
function showVideoPlan() {
  if (videoState.video === null) {
    return;
  }
  const plan = createVideoPlan();
  setText("video-plan", "將壓縮 " + plan.frameCount + " 幀，" + plan.width + " x " + plan.height);
}

/**
 * 判斷是否只壓縮了影片的其中一段。
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 * @returns {boolean} 只有一段時為 true
 */
function isPartOfVideo(plan) {
  return Math.abs(videoState.video.duration - plan.frameCount / plan.fps) > 0.1;
}

/**
 * 算出拿來和壓縮後比較的「原檔案大小」。
 * 只壓縮其中一段時，拿整支檔案來比並不公平，所以依時間比例換算。
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 * @returns {number} 檔案大小（byte）
 */
function originalSizeOfSegment(plan) {
  if (!isPartOfVideo(plan)) {
    return videoState.file.size;
  }
  const duration = plan.frameCount / plan.fps;
  return videoState.file.size * duration / videoState.video.duration;
}

/* ---------- 取出每一幀 ---------- */

/**
 * 載入影片，讓它可以逐幀取出畫面。
 * @param {string} url - 影片的網址
 * @param {function} onReady - 成功時呼叫 onReady(video)
 * @param {function} onError - 失敗時呼叫 onError(訊息)
 */
function openVideoFile(url, onReady, onError) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  let isDone = false;

  // 影片可以使用了，確認大小與長度都讀得到
  function finish() {
    if (isDone) {
      return;
    }
    if (video.videoWidth === 0) {
      isDone = true;
      onError("這個檔案沒有影像畫面。");
      return;
    }
    if (video.duration === Infinity) {
      video.currentTime = 1e7; // 有些錄影檔沒寫長度，跳到最後面瀏覽器就會算出來
      return;
    }
    isDone = true;
    onReady(video);
  }

  video.addEventListener("loadeddata", finish);
  video.addEventListener("seeked", function () {
    if (video.duration !== Infinity) {
      finish(); // 跳到最後面之後，長度就算出來了
    }
  });
  video.addEventListener("error", function () {
    if (!isDone) {
      isDone = true;
      onError("瀏覽器無法播放這支影片。請使用編碼為 H.264、VP8、VP9 或 AV1 的 MP4、MOV、WebM、MKV。iPhone 的 HEVC 影片請先轉成 H.264。");
    }
  });
  video.src = url;
}

/**
 * 依照計畫逐幀取出畫面。
 * @param {HTMLVideoElement} video - 已載入的影片
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 * @param {function} onFrame - 每取得一幀就呼叫 onFrame(rgba, 第幾幀)
 * @param {function} onDone - 全部完成後呼叫的函式
 * @param {function} onError - 失敗時呼叫 onError(訊息)
 * @returns {Object} 讀取工作，把 isCancelled 設成 true 就會停止
 */
function readVideoFrames(video, plan, onFrame, onDone, onError) {
  const task = { isCancelled: false };
  const canvas = document.createElement("canvas");
  canvas.width = plan.width;
  canvas.height = plan.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let index = 0;
  let timeoutId = 0;

  // 請影片跳到下一幀的時間
  function requestFrame() {
    if (task.isCancelled) {
      cleanUp();
      return;
    }
    if (index >= plan.frameCount) {
      cleanUp();
      onDone();
      return;
    }
    // 取每一格時間的正中間，避免剛好落在兩幀交界
    const time = plan.startTime + (index + 0.5) / plan.fps;
    const target = Math.min(time, video.duration - 0.001);
    timeoutId = setTimeout(function () {
      cleanUp();
      onError("讀取影片畫面逾時，請換一支影片或縮短長度。");
    }, 10000);
    if (Math.abs(video.currentTime - target) < 0.00001) {
      handleSeeked(); // 時間沒有改變時不會有 seeked 事件
    } else {
      video.currentTime = target;
    }
  }

  // 跳到了，取出畫面
  function handleSeeked() {
    clearTimeout(timeoutId);
    if (task.isCancelled) {
      cleanUp();
      return;
    }
    context.drawImage(video, 0, 0, plan.width, plan.height);
    const pixels = context.getImageData(0, 0, plan.width, plan.height);
    onFrame(pixels.data, index);
    index += 1;
    setTimeout(requestFrame, 0); // 讓瀏覽器有空更新進度條
  }

  // 結束時移除監聽
  function cleanUp() {
    clearTimeout(timeoutId);
    video.removeEventListener("seeked", handleSeeked);
  }

  video.addEventListener("seeked", handleSeeked);
  requestFrame();
  return task;
}

/* ---------- 執行壓縮 ---------- */

/** 按下「壓縮影片」後執行。 */
function startVideoCompression() {
  const plan = createVideoPlan();
  const encoder = h264CreateEncoder({
    width: plan.width,
    height: plan.height,
    fps: plan.fps,
    qp: Number(byId("video-qp").value)
  });
  const frames = [];
  const counter = createDistortionCounter();
  const startTime = performance.now();

  setVideoBusy(true);
  byId("video-original").pause();
  updateVideoProgress(0, plan.frameCount, startTime);

  videoState.task = readVideoFrames(videoState.video, plan, function (rgba, index) {
    const result = h264EncodeFrame(encoder, rgba);
    frames.push({ nal: result.nal, isKeyFrame: result.isKeyFrame });
    // result.picture 就是解碼端會看到的畫面，直接拿來和原始亮度比較
    distortionAddPlane(counter, encoder.source.y, encoder.source.width,
      result.picture.y, result.picture.width, plan.width, plan.height);
    updateVideoProgress(index + 1, plan.frameCount, startTime);
  }, function () {
    const file = videoState.file;
    copyVideoSound(plan, function (audio) {
      if (videoState.file !== file || videoState.task === null) {
        return; // 使用者已經換了檔案，或按了取消
      }
      videoState.copiedAudio = audio;
      videoState.compressed = mp4Write({
        width: plan.width, height: plan.height, fps: plan.fps,
        sps: encoder.sps, pps: encoder.pps, frames: frames, audio: audio
      });
      const seconds = (performance.now() - startTime) / 1000;
      setVideoBusy(false);
      showCompressedVideo(plan);
      showVideoNumbers(plan, encoder.stats, distortionSummary(counter), seconds);
    });
  }, function (message) {
    setVideoBusy(false);
    showStatus("video-status", message, "error");
  });
}

/**
 * 取出和畫面同一段時間的聲音。不能複製時得到 null，影片仍然會完成。
 * @param {Object} plan - 壓縮計畫，由 createVideoPlan 產生
 * @param {function} onDone - 完成後呼叫 onDone(audio)
 */
function copyVideoSound(plan, onDone) {
  if (videoState.audio.state !== "copy") {
    onDone(null);
    return;
  }
  audioCutSegment(videoState.file, videoState.audio.track, plan.startTime, plan.frameCount / plan.fps,
    onDone, function () {
      onDone(null);
    });
}

/**
 * 壓縮中：顯示進度與取消按鈕，並鎖住設定。
 * @param {boolean} isBusy - 是不是正在壓縮
 */
function setVideoBusy(isBusy) {
  if (!isBusy) {
    videoState.task = null;
  }
  setVisible("video-start", !isBusy);
  setVisible("video-cancel", isBusy);
  setVisible("video-progress-row", isBusy);
  byId("video-settings").disabled = isBusy;
}

/** 取消進行中的壓縮。 */
function cancelVideoCompression() {
  if (videoState.task !== null) {
    videoState.task.isCancelled = true;
    setVideoBusy(false);
    showStatus("video-status", "已取消壓縮。", "info");
  }
}

/**
 * 更新進度條與剩餘時間。
 * @param {number} done - 完成幾幀
 * @param {number} total - 一共幾幀
 * @param {number} startTime - 開始的時間（毫秒）
 */
function updateVideoProgress(done, total, startTime) {
  byId("video-progress").max = total;
  byId("video-progress").value = done;
  let text = "第 " + done + " / " + total + " 幀";
  if (done >= 5) {
    const elapsed = (performance.now() - startTime) / 1000;
    text += "，約剩 " + Math.ceil((elapsed / done) * (total - done)) + " 秒";
  }
  setText("video-progress-text", text);
}
