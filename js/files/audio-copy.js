/**
 * @file audio-copy.js - 影片的聲音：直接複製，或解開成波形
 *
 * 聲音在原檔裡本來就壓縮過，切成一小包一小包，每包約 0.02 秒。
 * 壓縮影片時，只挑出和畫面同一段時間的那幾包，原封不動放進新的 MP4，音質不變。
 * 解壓縮影片時，用瀏覽器內建的功能解開成波形，用來播放與存成 AVI。
 */

/* ---------- 複製聲音 ---------- */

/** 從切點往前多帶 0.1 秒。聲音的每一包會用到前一包的內容，少了它開頭會有雜音。 */
const AUDIO_LEAD_SECONDS = 0.1;

/**
 * 讀取聲音的索引，完成後呼叫 onDone(result)。
 * result 是 { state, codec, track }，state 有四種：
 *   "copy"         可以複製
 *   "none"         影片沒有聲音
 *   "unsupported"  有聲音，但這種格式不能放進 MP4
 *   "unknown"      讀不出來
 * track 是 { codec, entry, timeScale, packets }，packets 記錄每一包的位置、大小、時間與長度。
 * @param {File} file - 使用者選的檔案
 * @param {function} onDone - 完成後呼叫的函式
 */
function audioOpenTrack(file, onDone) {
  // 任何一步失敗都當成讀不出來
  function fail() {
    onDone({ state: "unknown", codec: "無法得知", track: null });
  }
  file.slice(0, 4).arrayBuffer().then(function (buffer) {
    const start = new Uint8Array(buffer);
    if (start.length === 4 && mp4ReadNumber(start, 0, 4) === 0x1a45dfa3) { // WebM 與 MKV 的開頭
      file.arrayBuffer().then(function (content) {
        let result = null;
        try {
          result = mkvReadAudio(new Uint8Array(content));
        } catch (error) {
          fail();
          return;
        }
        onDone(result);
      }, fail);
      return;
    }
    mp4ReadAudio(file, onDone, fail);
  }, fail);
}

/**
 * 取出其中一段時間的聲音，完成後呼叫 onDone(audio)，這段時間沒有聲音時 audio 是 null。
 * audio 是 { entry, timeScale, packets, durations, skip, delay, byteCount }：
 *   skip   播放時要跳過的開頭（前面多帶的部分）
 *   delay  聲音比畫面晚開始多久
 * @param {File} file - 使用者選的檔案
 * @param {Object} track - 聲音的索引，由 audioOpenTrack 取得
 * @param {number} startTime - 從第幾秒開始
 * @param {number} seconds - 要幾秒
 * @param {function} onDone - 完成後呼叫的函式
 * @param {function} onError - 失敗時呼叫的函式
 */
function audioCutSegment(file, track, startTime, seconds, onDone, onError) {
  const scale = track.timeScale;
  const start = Math.round(startTime * scale);
  const end = Math.round((startTime + seconds) * scale);
  const lead = Math.round(AUDIO_LEAD_SECONDS * scale);
  const chosen = [];
  let firstByte = Infinity;
  let lastByte = 0;
  for (let i = 0; i < track.packets.length; i += 1) {
    const packet = track.packets[i];
    if (packet.time + packet.duration > start - lead && packet.time < end) {
      chosen.push(packet);
      firstByte = Math.min(firstByte, packet.at);
      lastByte = Math.max(lastByte, packet.at + packet.size);
    }
  }
  if (chosen.length === 0 || chosen[chosen.length - 1].time + chosen[chosen.length - 1].duration <= start) {
    onDone(null);
    return;
  }

  file.slice(firstByte, lastByte).arrayBuffer().then(function (buffer) {
    const bytes = new Uint8Array(buffer);
    const audio = {
      entry: track.entry,
      timeScale: scale,
      packets: [],
      durations: [],
      skip: Math.max(0, start - chosen[0].time),
      delay: Math.max(0, chosen[0].time - start),
      byteCount: 0
    };
    for (let i = 0; i < chosen.length; i += 1) {
      const from = chosen[i].at - firstByte;
      audio.packets.push(bytes.subarray(from, from + chosen[i].size));
      audio.byteCount += chosen[i].size;
      if (i + 1 < chosen.length) {
        audio.durations.push(chosen[i + 1].time - chosen[i].time);
      } else {
        audio.durations.push(chosen[i].duration);
      }
    }
    if (track.codec === "Opus") {
      audio.entry = audioSetOpusSkip(track.entry, audio.skip);
    }
    onDone(audio);
  }, onError);
}

/**
 * Opus 的格式說明裡也記著「開頭要跳過多少」，瀏覽器是看這個值，
 * 所以要改成和切點一致，聲音才不會變慢。
 * @param {Uint8Array} entry - 原本的格式說明
 * @param {number} skip - 開頭要跳過幾個樣本
 * @returns {Uint8Array} 改好的格式說明
 */
function audioSetOpusSkip(entry, skip) {
  const result = entry.slice();
  const at = 46; // 固定位置：外盒 8 + 固定欄位 28 + dOps 盒子 8 + 版本與聲道數 2
  result.set(mp4Number(skip, 2), at);
  return result;
}

/* ---------- 聲音格式說明 ---------- */

/**
 * 組成 MP4 的聲音格式說明。播放器要先讀到它，才知道怎麼解開後面的聲音。
 * @param {string} name - 格式名稱，例如 "mp4a" 或 "Opus"
 * @param {number} channels - 聲道數
 * @param {number} sampleRate - 每秒幾個樣本
 * @param {Uint8Array} config - 解碼器需要的設定盒子：AAC 與 MP3 是 esds，Opus 是 dOps，FLAC 是 dfLa
 * @returns {Uint8Array} 格式說明
 */
function audioBuildEntry(name, channels, sampleRate, config) {
  let rate = sampleRate;
  if (rate > 65535) {
    rate = 0; // 這個欄位只有 16 位元，放不下時以 config 裡的為準
  }
  return mp4Box(name, [
    mp4Zeros(6), mp4Number(1, 2), mp4Zeros(8),
    mp4Number(channels, 2), mp4Number(16, 2), mp4Zeros(4), mp4Number(rate * 65536, 4),
    config
  ]);
}

/**
 * 組出 AAC 與 MP3 的設定盒子。
 * @param {number} type - 格式代號
 * @param {Uint8Array|null} settings - AAC 解碼器需要的設定，MP3 沒有
 * @returns {Uint8Array} esds 盒子
 */
function audioBuildEsds(type, settings) {
  let decoder = mp4Join([new Uint8Array([type, 0x15]), mp4Zeros(11)]);
  if (settings !== null) {
    decoder = mp4Join([decoder, audioDescriptor(5, settings)]);
  }
  const stream = mp4Join([mp4Zeros(3), audioDescriptor(4, decoder), audioDescriptor(6, new Uint8Array([2]))]);
  return mp4FullBox("esds", 0, [audioDescriptor(3, stream)]);
}

/**
 * 組出 esds 裡的一個欄位：種類 + 長度 + 內容。長度每個 byte 只用 7 個位元。
 * @param {number} tag - 欄位的種類
 * @param {Uint8Array} content - 欄位的內容
 * @returns {Uint8Array} 欄位
 */
function audioDescriptor(tag, content) {
  return mp4Join([
    new Uint8Array([tag, 0x80 | (content.length >> 7), content.length & 127]), content
  ]);
}

/**
 * 組出 Opus 的設定盒子。
 * 內容和原本的 OpusHead 相同，只是 MP4 規定數字的高位在前，所以要反過來寫。
 * @param {Uint8Array} head - OpusHead 的內容
 * @returns {Uint8Array} dOps 盒子
 */
function audioBuildOpusConfig(head) {
  return mp4Box("dOps", [new Uint8Array([
    0, head[9], head[11], head[10], head[15], head[14], head[13], head[12], head[17], head[16], head[18]
  ]), head.slice(19)]);
}

/* ---------- 解開聲音 ---------- */

/** 解開後每秒有幾個聲音樣本。 */
const AUDIO_DECODE_RATE = 48000;

/**
 * 解開檔案裡的聲音，完成後呼叫 onDone(sound)。
 * sound 是 { state, codec, buffer, delay }：
 *   state   "ready" 成功、"none" 沒有聲音、"failed" 解不開
 *   buffer  瀏覽器的 AudioBuffer，裡面是還原後的波形
 *   delay   聲音比畫面晚幾秒開始
 * @param {File} file - 使用者選的檔案
 * @param {function} onDone - 完成後呼叫的函式
 */
function audioDecodeFile(file, onDone) {
  audioOpenTrack(file, function (result) {
    // 任何一步失敗都回報解不開，畫面仍然可以播放
    function fail() {
      onDone({ state: "failed", codec: result.codec, buffer: null, delay: 0 });
    }
    if (result.state === "none") {
      onDone({ state: "none", codec: "", buffer: null, delay: 0 });
      return;
    }
    if (result.state !== "copy" || result.track.packets.length === 0) {
      fail();
      return;
    }
    file.arrayBuffer().then(function (content) {
      const context = new OfflineAudioContext(1, 1, AUDIO_DECODE_RATE);
      context.decodeAudioData(content).then(function (buffer) {
        const track = result.track;
        onDone({
          state: "ready",
          codec: result.codec,
          buffer: buffer,
          delay: Math.max(0, track.packets[0].time / track.timeScale)
        });
      }, fail);
    }, fail);
  });
}

/**
 * 把聲音排成 PCM：每個樣本用 16 位元的整數表示，左右聲道輪流放。
 * 長度和畫面一樣長，聲音不夠長的地方是 0（靜音）。超過 2 個聲道時只取前 2 個。
 * @param {Object} sound - 解開的聲音，由 audioDecodeFile 取得
 * @param {number} seconds - 影片長度（秒）
 * @returns {Object} { data, channels, rate }
 */
function audioToPcm(sound, seconds) {
  const buffer = sound.buffer;
  const rate = buffer.sampleRate;
  const channels = Math.min(2, buffer.numberOfChannels);
  const total = Math.round(seconds * rate);
  const start = Math.round(sound.delay * rate);
  const data = new Int16Array(total * channels);
  for (let channel = 0; channel < channels; channel += 1) {
    const wave = buffer.getChannelData(channel); // 每個樣本是 -1 到 1 的小數
    const count = Math.min(wave.length, total - start);
    for (let i = 0; i < count; i += 1) {
      const value = Math.max(-1, Math.min(1, wave[i]));
      data[(start + i) * channels + channel] = Math.round(value * 32767);
    }
  }
  return { data: data, channels: channels, rate: rate };
}
