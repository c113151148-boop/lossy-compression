/**
 * @file drawings.js - 用程式畫出的圖案，以及範例照片與範例影片
 *
 * 上傳區的圖案與兩個範例都是即時畫出來的，專案裡不需要放圖片或影片檔。
 *   照片上傳區    DCT 的 64 種紋理
 *   影片上傳區    動態補償的移動向量
 *   解壓縮上傳區  由粗到細的方塊
 */

/* ---------- 上傳區的圖案 ---------- */

/** 重畫目前看得到的上傳區圖案。 */
function drawAllArt() {
  drawArt("photo-art", drawDctArt);
  drawArt("video-art", drawMotionArt);
  drawArt("photo-unpack-art", drawRestoreArt);
  drawArt("video-unpack-art", drawRestoreArt);
}

/**
 * 準備好 canvas 的大小與顏色，再呼叫 draw 畫圖。
 * @param {string} canvasId - canvas 的 id
 * @param {function} draw - 畫圖的函式，格式是 draw(context, width, height, color)
 */
function drawArt(canvasId, draw) {
  const canvas = byId(canvasId);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) {
    return; // 這一頁目前沒有顯示
  }
  const density = Math.min(window.devicePixelRatio, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext("2d");
  context.scale(density, density);
  const styles = getComputedStyle(canvas);
  draw(context, width, height, styles.color);
}

/**
 * 畫出 64 種紋理：往右水平變化越快，往下垂直變化越快。
 * @param {CanvasRenderingContext2D} context - canvas 的畫筆
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {string} color - 圖案的顏色
 */
function drawDctArt(context, width, height, color) {
  const tile = Math.max(width, height) / 8;
  const gap = tile * 0.08;
  const cell = (tile - gap) / 8;
  context.fillStyle = color;
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const value = Math.cos(((2 * x + 1) * u * Math.PI) / 16) *
                        Math.cos(((2 * y + 1) * v * Math.PI) / 16);
          context.globalAlpha = (value + 1) / 2;
          context.fillRect(u * tile + gap / 2 + x * cell, v * tile + gap / 2 + y * cell,
            cell + 0.4, cell + 0.4);
        }
      }
    }
  }
}

/**
 * 每個方塊畫一支箭頭，代表它從前一幀的哪裡移過來。
 * @param {CanvasRenderingContext2D} context - canvas 的畫筆
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {string} color - 圖案的顏色
 */
function drawMotionArt(context, width, height, color) {
  const size = Math.max(36, width / 18);
  context.strokeStyle = color;
  context.fillStyle = color;
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      const centerX = x + size / 2;
      const centerY = y + size / 2;
      const angle = Math.sin(centerX / width * 4) * 0.9 + Math.cos(centerY / height * 3) * 0.7;
      const length = size * (0.18 + 0.24 * Math.abs(Math.sin(centerX / 90 + centerY / 130)));
      const tipX = centerX + Math.cos(angle) * length;
      const tipY = centerY + Math.sin(angle) * length;

      context.globalAlpha = 0.28;
      context.lineWidth = 1;
      context.strokeRect(x + 0.5, y + 0.5, size, size);
      context.globalAlpha = 0.95;
      context.lineWidth = 2;
      context.beginPath();
      context.moveTo(centerX - Math.cos(angle) * length, centerY - Math.sin(angle) * length);
      context.lineTo(tipX, tipY);
      context.stroke();
      context.beginPath();
      context.arc(tipX, tipY, 3.2, 0, Math.PI * 2);
      context.fill();
    }
  }
}

/**
 * 左邊是大方塊，越往右方塊越小。
 * @param {CanvasRenderingContext2D} context - canvas 的畫筆
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {string} color - 圖案的顏色
 */
function drawRestoreArt(context, width, height, color) {
  const sizes = [64, 32, 16, 8];
  const bandWidth = width / sizes.length;
  context.fillStyle = color;
  for (let band = 0; band < sizes.length; band += 1) {
    const size = sizes[band];
    const left = band * bandWidth;
    context.save();
    context.beginPath();
    context.rect(left, 0, bandWidth + 1, height);
    context.clip();
    for (let y = 0; y < height; y += size) {
      for (let x = Math.floor(left / size) * size; x < left + bandWidth; x += size) {
        const u = (x + size / 2) / width;
        const v = (y + size / 2) / height;
        const wave = Math.sin(u * 9 + Math.sin(v * 5) * 1.6) * Math.cos(v * 6 - u * 3);
        context.globalAlpha = 0.08 + 0.85 * (wave + 1) / 2;
        context.fillRect(x, y, size, size);
      }
    }
    context.restore();
  }
}

/* ---------- 範例照片與範例影片 ---------- */

/**
 * 固定的假亂數，同樣的 seed 每次都得到同樣的值，草才不會閃動。
 * @param {number} seed - 任意數字
 * @returns {number} 0 到 1 的小數
 */
function sampleRandom(seed) {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
}

/**
 * 畫一張風景。
 * @param {CanvasRenderingContext2D} context - canvas 的畫筆
 * @param {number} width - 寬度（像素）
 * @param {number} height - 高度（像素）
 * @param {number} shift - 景物往左移多少，影片用它做出鏡頭平移
 */
function drawSampleScene(context, width, height, shift) {
  const sky = context.createLinearGradient(0, 0, 0, height * 0.7);
  sky.addColorStop(0, "#d9783f");
  sky.addColorStop(1, "#ffe6b8");
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#fff3c4";
  context.beginPath();
  context.arc(width * 0.72, height * 0.3, height * 0.09, 0, Math.PI * 2);
  context.fill();

  const layers = [["#c9a78c", 0.52, 0.1, 0.3], ["#8c7464", 0.62, 0.08, 0.6], ["#4b433e", 0.74, 0.05, 1]];
  for (let i = 0; i < layers.length; i += 1) {
    const layer = layers[i];
    context.fillStyle = layer[0];
    context.beginPath();
    context.moveTo(0, height);
    for (let x = 0; x <= width; x += 2) {
      const at = (x + shift * layer[3]) / width;
      const ridge = Math.sin(at * 7 + i * 2) + 0.45 * Math.sin(at * 19 + i) + 0.12 * Math.sin(at * 67);
      context.lineTo(x, height * (layer[1] - layer[2] * ridge));
    }
    context.lineTo(width, height);
    context.fill();
  }

  // 前景的草地，細節多，最容易看出壓縮失真
  const fieldWidth = width * 1.6;
  for (let i = 0; i < 2600; i += 1) {
    const depth = i / 2600; // 由遠到近
    const x = sampleRandom(i) * fieldWidth - shift;
    const y = height * (0.84 + depth * 0.2);
    const bend = (sampleRandom(i + 5000) - 0.5) * height * 0.05;
    const hue = 80 + Math.floor(sampleRandom(i + 9000) * 50);
    const light = 16 + Math.floor(sampleRandom(i + 13000) * 30);
    context.strokeStyle = "hsl(" + hue + ", 45%, " + light + "%)";
    context.lineWidth = height / 420;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + bend, y - height * (0.03 + depth * 0.05));
    context.stroke();
  }
}

/**
 * 產生範例照片，完成後呼叫 onReady(file)。
 * @param {function} onReady - 完成後呼叫的函式
 */
function createSamplePhoto(onReady) {
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 800;
  const context = canvas.getContext("2d");
  drawSampleScene(context, 1200, 800, 0);
  canvas.toBlob(function (blob) {
    onReady(new File([blob], "範例照片.png", { type: "image/png" }));
  }, "image/png");
}

/**
 * 產生一段 3 秒的範例影片，用 H.264 編碼器以高品質壓縮，完成後呼叫 onReady(file)。
 * @param {function} onProgress - 每完成一幀就呼叫，參數是 0 到 1 的進度
 * @param {function} onReady - 完成後呼叫的函式
 */
function createSampleVideo(onProgress, onReady) {
  const width = 640;
  const height = 360;
  const fps = 24;
  const frameCount = 72;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const encoder = h264CreateEncoder({ width: width, height: height, fps: fps, qp: 14 });
  const frames = [];

  // 畫一幀、壓縮一幀，再排定下一幀，讓瀏覽器有空更新畫面
  function next() {
    const index = frames.length;
    if (index === frameCount) {
      createSampleAudio(frameCount / fps, function (audio) {
        const bytes = mp4Write({
          width: width, height: height, fps: fps,
          sps: encoder.sps, pps: encoder.pps, frames: frames, audio: audio
        });
        onReady(new File([bytes], "範例影片.mp4", { type: "video/mp4" }));
      });
      return;
    }
    drawSampleScene(context, width, height, index * 2);
    drawSampleBall(context, height, index);
    const pixels = context.getImageData(0, 0, width, height);
    const result = h264EncodeFrame(encoder, pixels.data);
    frames.push({ nal: result.nal, isKeyFrame: result.isKeyFrame });
    onProgress(frames.length / frameCount);
    setTimeout(next, 0);
  }
  next();
}

/**
 * 畫出彈跳的球。
 * @param {CanvasRenderingContext2D} context - canvas 的畫筆
 * @param {number} height - 高度（像素）
 * @param {number} index - 第幾幀
 */
function drawSampleBall(context, height, index) {
  const radius = height * 0.075;
  const x = 60 + index * 7;
  const y = height * 0.8 - Math.abs(Math.sin(index / 9)) * height * 0.45;
  context.fillStyle = "#f04a24";
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fill();
  context.strokeStyle = "#ffffff";
  context.lineWidth = 4;
  context.beginPath();
  context.arc(x, y, radius * 0.55, index / 6, index / 6 + 2.4);
  context.stroke();
}

/* ---------- 範例影片的配樂 ---------- */

/**
 * 產生範例影片的配樂：一小段旋律，球每次落地時有「咚」一聲，方便檢查聲音有沒有對準畫面。
 * 用瀏覽器內建的 AudioEncoder 壓縮成 Opus；瀏覽器沒有這個功能時就沒有配樂。
 * @param {number} seconds - 長度（秒）
 * @param {function} onReady - 完成後呼叫 onReady(audio)，格式見 audioCutSegment
 */
function createSampleAudio(seconds, onReady) {
  if (typeof AudioEncoder === "undefined") {
    onReady(null);
    return;
  }
  const rate = 48000;
  const wave = drawSampleWave(seconds, rate);
  const audio = { entry: null, timeScale: rate, packets: [], durations: [], skip: 0, delay: 0, byteCount: 0 };
  let isDone = false;
  // 只回報一次結果
  function finish(result) {
    if (!isDone) {
      isDone = true;
      onReady(result);
    }
  }
  // 失敗時當成沒有配樂
  function fail() {
    finish(null);
  }

  try {
    const encoder = new AudioEncoder({
      output: function (chunk, details) {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        if (audio.entry === null) {
          const head = new Uint8Array(details.decoderConfig.description);
          audio.entry = audioBuildEntry("Opus", 1, rate, audioBuildOpusConfig(head));
          audio.skip = head[10] + head[11] * 256; // 編碼器開頭多出來的部分，播放時跳過
        }
        audio.packets.push(bytes);
        audio.durations.push(960); // 每包 0.02 秒
        audio.byteCount += bytes.length;
      },
      error: fail
    });
    encoder.configure({ codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: 64000 });
    const data = new AudioData({
      format: "f32", sampleRate: rate, numberOfFrames: wave.length, numberOfChannels: 1, timestamp: 0, data: wave
    });
    encoder.encode(data);
    data.close();
    encoder.flush().then(function () {
      encoder.close();
      if (audio.entry === null) {
        fail();
        return;
      }
      finish(audio);
    }, fail);
  } catch (error) {
    fail();
  }
}

/**
 * 用正弦波算出每個時間點的聲音。
 * @param {number} seconds - 長度（秒）
 * @param {number} rate - 每秒幾個樣本
 * @returns {Float32Array} 波形，每個樣本是 -1 到 1 的小數
 */
function drawSampleWave(seconds, rate) {
  const wave = new Float32Array(Math.round(seconds * rate));
  const melody = [261.6, 329.6, 392, 523.3, 440, 392, 329.6, 293.7]; // Do Mi Sol Do La Sol Mi Re
  const noteLength = 0.375;
  const landing = Math.PI * 9 / 24; // 球每隔幾秒落地一次，見 drawSampleBall
  for (let i = 0; i < wave.length; i += 1) {
    const time = i / rate;
    const note = Math.floor(time / noteLength);
    const noteTime = time - note * noteLength;
    const tone = Math.sin(2 * Math.PI * melody[note % melody.length] * time);
    wave[i] = 0.16 * tone * Math.min(1, noteTime * 100) * Math.exp(-noteTime * 6);

    const bounceTime = time % landing;
    if (time >= landing) {
      wave[i] += 0.5 * Math.sin(2 * Math.PI * 110 * bounceTime) * Math.exp(-bounceTime * 22);
    }
  }
  return wave;
}
