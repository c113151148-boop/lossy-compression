/**
 * @file mp4-writer.js - 把畫面與聲音裝成 MP4 檔案
 *
 * MP4 由一個個「盒子」組成，每個盒子是 長度 + 4 個字母的名稱 + 內容，盒子裡還可以有盒子：
 *   ftyp  檔案種類
 *   moov  目錄：每條軌道的格式、每一幀的大小、時間與位置
 *   mdat  壓縮後的畫面與聲音
 * 目錄放在資料前面，網頁不用下載完整個檔案就能開始播放。
 */

/* ---------- 盒子 ---------- */

/**
 * 把一個數字寫成 count 個 byte，高位在前。
 * @param {number} value - 0 以上的整數
 * @param {number} count - 要用幾個 byte
 * @returns {Uint8Array} 寫好的 byte
 */
function mp4Number(value, count) {
  const bytes = new Uint8Array(count);
  let rest = value;
  for (let i = count - 1; i >= 0; i -= 1) {
    bytes[i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
  return bytes;
}

/**
 * 把英文字變成 byte。
 * @param {string} text - 英文字
 * @returns {Uint8Array} 每個字母一個 byte
 */
function mp4Text(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i);
  }
  return bytes;
}

/**
 * 產生 count 個 0，用來填滿沒有使用的欄位。
 * @param {number} count - 要幾個 0
 * @returns {Uint8Array} 全部是 0 的 byte
 */
function mp4Zeros(count) {
  return new Uint8Array(count);
}

/**
 * 把好幾段資料接成一段。
 * @param {Uint8Array[]} parts - 要接起來的資料
 * @returns {Uint8Array} 接好的資料
 */
function mp4Join(parts) {
  let size = 0;
  for (let i = 0; i < parts.length; i += 1) {
    size += parts[i].length;
  }
  const result = new Uint8Array(size);
  let at = 0;
  for (let i = 0; i < parts.length; i += 1) {
    result.set(parts[i], at);
    at += parts[i].length;
  }
  return result;
}

/**
 * 組出一個完整的盒子：長度 + 名稱 + 內容。
 * @param {string} name - 4 個字母的名稱
 * @param {Uint8Array[]} parts - 盒子的內容
 * @returns {Uint8Array} 盒子
 */
function mp4Box(name, parts) {
  const content = mp4Join(parts);
  return mp4Join([mp4Number(content.length + 8, 4), mp4Text(name), content]);
}

/**
 * 組出帶版本與旗標的盒子。
 * @param {string} name - 4 個字母的名稱
 * @param {number} flags - 旗標
 * @param {Uint8Array[]} parts - 盒子的內容
 * @returns {Uint8Array} 盒子
 */
function mp4FullBox(name, flags, parts) {
  const version = mp4Number(flags, 4);
  return mp4Box(name, [version].concat(parts));
}

/* ---------- 主流程 ---------- */

/**
 * 建立 MP4。frames 的每一項是 { nal, isKeyFrame }，audio 是要放進去的聲音，沒有聲音時是 null。
 * @param {Object} video - { width, height, fps, sps, pps, frames, audio }
 * @returns {Uint8Array} 完整的 .mp4 檔案內容
 */
function mp4Write(video) {
  const tracks = [mp4PrepareVideo(video)];
  if (video.audio !== null) {
    tracks.push(mp4PrepareAudio(video));
  }
  const chunks = mp4Interleave(tracks);

  const fileType = mp4Box("ftyp", [
    mp4Text("isom"), mp4Number(512, 4), mp4Text("isomavc1mp41")
  ]);
  // 目錄裡要寫資料的位置，但位置又取決於目錄多大，所以先做一次量大小
  const measured = mp4BuildDirectory(video, tracks, 0);
  const dataStart = fileType.length + measured.length + 8;
  const directory = mp4BuildDirectory(video, tracks, dataStart);
  const data = mp4Box("mdat", chunks);
  return mp4Join([fileType, directory, data]);
}

/**
 * 把畫面整理成軌道。畫面與聲音用同樣的格式，後面就能用同一套程式處理：
 *   samples    每一幀或每一包聲音的資料
 *   durations  每一個占幾個時間單位
 *   timeScale  1 秒有幾個時間單位
 *   chunks     分成幾段存放，由 mp4Interleave 填入
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @returns {Object} 畫面軌道
 */
function mp4PrepareVideo(video) {
  const track = {
    kind: "video", samples: [], durations: [], timeScale: video.fps, skip: 0, delay: 0, chunks: []
  };
  for (let i = 0; i < video.frames.length; i += 1) {
    const nal = video.frames[i].nal;
    track.samples.push(mp4Join([mp4Number(nal.length, 4), nal])); // 每一幀前面加上長度
    track.durations.push(1); // 時間單位設成 fps，所以每一幀剛好占 1 個單位
  }
  return track;
}

/**
 * 把聲音整理成軌道，格式見 mp4PrepareVideo。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @returns {Object} 聲音軌道
 */
function mp4PrepareAudio(video) {
  const audio = video.audio;
  return {
    kind: "audio", samples: audio.packets, durations: audio.durations, timeScale: audio.timeScale,
    skip: audio.skip, delay: audio.delay, chunks: []
  };
}

/**
 * 決定資料的存放順序：每 1 秒的畫面後面，接著放同 1 秒的聲音。
 * 交錯存放，播放器才不用在檔案裡跳來跳去。
 * @param {Object[]} tracks - 所有軌道
 * @returns {Uint8Array[]} 依序排好的資料
 */
function mp4Interleave(tracks) {
  const parts = [];
  const next = [];  // 每條軌道下一個要放的是第幾個
  const times = []; // 每條軌道目前放到什麼時間
  let remaining = 0;
  for (let i = 0; i < tracks.length; i += 1) {
    next.push(0);
    times.push(tracks[i].delay - tracks[i].skip);
    remaining += tracks[i].samples.length;
  }
  let position = 0;
  for (let second = 1; remaining > 0; second += 1) {
    for (let i = 0; i < tracks.length; i += 1) {
      const track = tracks[i];
      const chunk = { position: position, count: 0 };
      while (next[i] < track.samples.length && times[i] < second * track.timeScale) {
        const sample = track.samples[next[i]];
        parts.push(sample);
        position += sample.length;
        times[i] += track.durations[next[i]];
        next[i] += 1;
        chunk.count += 1;
        remaining -= 1;
      }
      if (chunk.count > 0) {
        track.chunks.push(chunk);
      }
    }
  }
  return parts;
}

/* ---------- 目錄 ---------- */

/**
 * 整支影片的時間單位：千分之一幀，剪輯表才能寫出精確的時間。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @returns {number} 1 秒有幾個時間單位
 */
function mp4MovieScale(video) {
  return video.fps * 1000;
}

/**
 * 畫面的旋轉與縮放設定：不旋轉、不縮放。
 * @returns {Uint8Array} 36 個 byte 的設定
 */
function mp4Matrix() {
  return mp4Join([
    mp4Number(65536, 4), mp4Zeros(12), mp4Number(65536, 4), mp4Zeros(12), mp4Number(1073741824, 4)
  ]);
}

/**
 * 組出整個 moov 盒子。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @param {Object[]} tracks - 所有軌道
 * @param {number} dataStart - 壓縮資料在檔案裡的起點
 * @returns {Uint8Array} moov 盒子
 */
function mp4BuildDirectory(video, tracks, dataStart) {
  const movieHeader = mp4FullBox("mvhd", 0, [
    mp4Zeros(8), mp4Number(mp4MovieScale(video), 4), mp4Number(video.frames.length * 1000, 4),
    mp4Number(65536, 4), mp4Number(256, 2), mp4Zeros(10), mp4Matrix(), mp4Zeros(24),
    mp4Number(tracks.length + 1, 4)
  ]);
  const parts = [movieHeader];
  for (let i = 0; i < tracks.length; i += 1) {
    parts.push(mp4BuildTrack(video, tracks[i], i + 1, dataStart));
  }
  return mp4Box("moov", parts);
}

/**
 * 組出一條軌道的 trak 盒子。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @param {Object} track - 一條軌道，格式見 mp4PrepareVideo
 * @param {number} trackId - 軌道編號，從 1 開始
 * @param {number} dataStart - 壓縮資料在檔案裡的起點
 * @returns {Uint8Array} trak 盒子
 */
function mp4BuildTrack(video, track, trackId, dataStart) {
  let mediaDuration = 0;
  for (let i = 0; i < track.durations.length; i += 1) {
    mediaDuration += track.durations[i];
  }

  // 畫面與聲音只有這幾個欄位不同
  let volume = 0;
  let width = video.width;
  let height = video.height;
  let handlerType = "vide";
  let handlerName = "VideoHandler";
  let typeHeader = mp4FullBox("vmhd", 1, [mp4Zeros(8)]);
  if (track.kind === "audio") {
    volume = 256; // 代表 1.0，也就是原本的音量
    width = 0;
    height = 0;
    handlerType = "soun";
    handlerName = "SoundHandler";
    typeHeader = mp4FullBox("smhd", 0, [mp4Zeros(4)]);
  }

  const trackHeader = mp4FullBox("tkhd", 3, [
    mp4Zeros(8), mp4Number(trackId, 4), mp4Zeros(4), mp4Number(video.frames.length * 1000, 4),
    mp4Zeros(12), mp4Number(volume, 2), mp4Zeros(2), mp4Matrix(),
    mp4Number(width * 65536, 4), mp4Number(height * 65536, 4)
  ]);
  const mediaHeader = mp4FullBox("mdhd", 0, [
    mp4Zeros(8), mp4Number(track.timeScale, 4), mp4Number(mediaDuration, 4), mp4Number(0x55c4, 2), mp4Zeros(2)
  ]);
  const handler = mp4FullBox("hdlr", 0, [
    mp4Zeros(4), mp4Text(handlerType), mp4Zeros(12), mp4Text(handlerName), mp4Zeros(1)
  ]);
  const dataInfo = mp4Box("dinf", [
    mp4FullBox("dref", 0, [mp4Number(1, 4), mp4FullBox("url ", 1, [])])
  ]);
  const mediaInfo = mp4Box("minf", [typeHeader, dataInfo, mp4BuildSampleTable(video, track, dataStart)]);

  const parts = [trackHeader];
  if (track.kind === "audio") {
    parts.push(mp4BuildEditList(video, track, mediaDuration));
  }
  parts.push(mp4Box("mdia", [mediaHeader, handler, mediaInfo]));
  return mp4Box("trak", parts);
}

/**
 * 組出剪輯表：告訴播放器聲音要從哪裡開始播、播多久，畫面與聲音才會對準。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @param {Object} track - 聲音軌道，格式見 mp4PrepareVideo
 * @param {number} mediaDuration - 聲音的總長度
 * @returns {Uint8Array} edts 盒子
 */
function mp4BuildEditList(video, track, mediaDuration) {
  const movieScale = mp4MovieScale(video);
  const delay = Math.round(track.delay * movieScale / track.timeScale);
  const available = Math.floor((mediaDuration - track.skip) * movieScale / track.timeScale);
  const duration = Math.min(video.frames.length * 1000 - delay, available);
  const edits = [];
  if (delay > 0) {
    // 聲音比較晚開始：先空一段。全部是 1 代表「這段沒有聲音」
    edits.push(mp4Number(delay, 4), mp4Number(0xffffffff, 4), mp4Number(65536, 4));
  }
  edits.push(mp4Number(duration, 4), mp4Number(track.skip, 4), mp4Number(65536, 4));
  return mp4Box("edts", [mp4FullBox("elst", 0, [mp4Number(edits.length / 3, 4)].concat(edits))]);
}

/* ---------- 位置表 ---------- */

/**
 * 組出位置表（stbl 盒子）：每一幀的時間、大小與位置。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @param {Object} track - 一條軌道，格式見 mp4PrepareVideo
 * @param {number} dataStart - 壓縮資料在檔案裡的起點
 * @returns {Uint8Array} stbl 盒子
 */
function mp4BuildSampleTable(video, track, dataStart) {
  // stts：連續幾個一樣長的寫成一組 [幾個, 多長]
  const timing = [];
  let runLength = 0;
  for (let i = 0; i < track.durations.length; i += 1) {
    runLength += 1;
    if (i + 1 === track.durations.length || track.durations[i + 1] !== track.durations[i]) {
      timing.push(mp4Number(runLength, 4), mp4Number(track.durations[i], 4));
      runLength = 0;
    }
  }
  const sizes = [];
  for (let i = 0; i < track.samples.length; i += 1) {
    sizes.push(mp4Number(track.samples[i].length, 4));
  }
  const chunkRules = [];
  const positions = [];
  for (let i = 0; i < track.chunks.length; i += 1) {
    chunkRules.push(mp4Number(i + 1, 4), mp4Number(track.chunks[i].count, 4), mp4Number(1, 4));
    positions.push(mp4Number(dataStart + track.chunks[i].position, 4));
  }

  let entry = null;
  if (track.kind === "audio") {
    entry = video.audio.entry;
  } else {
    entry = mp4BuildVideoEntry(video);
  }
  const parts = [
    mp4FullBox("stsd", 0, [mp4Number(1, 4), entry]),
    mp4FullBox("stts", 0, [mp4Number(timing.length / 2, 4)].concat(timing)),
    // 每一段存了幾幀
    mp4FullBox("stsc", 0, [mp4Number(track.chunks.length, 4)].concat(chunkRules)),
    mp4FullBox("stsz", 0, [mp4Number(0, 4), mp4Number(sizes.length, 4)].concat(sizes)),
    // 每一段在檔案的哪裡
    mp4FullBox("stco", 0, [mp4Number(positions.length, 4)].concat(positions))
  ];
  if (track.kind === "video") {
    // 可以直接跳過去播放的 I 幀
    const keyFrames = [];
    for (let i = 0; i < video.frames.length; i += 1) {
      if (video.frames[i].isKeyFrame) {
        keyFrames.push(mp4Number(i + 1, 4));
      }
    }
    parts.push(mp4FullBox("stss", 0, [mp4Number(keyFrames.length, 4)].concat(keyFrames)));
  }
  return mp4Box("stbl", parts);
}

/**
 * 組出畫面的格式說明，裡面的 avcC 是解碼器需要的 SPS 與 PPS。
 * @param {Object} video - 整支影片的內容，格式見 mp4Write
 * @returns {Uint8Array} avc1 盒子
 */
function mp4BuildVideoEntry(video) {
  const config = mp4Box("avcC", [
    new Uint8Array([1, video.sps[1], video.sps[2], video.sps[3], 0xff, 0xe1]),
    mp4Number(video.sps.length, 2), video.sps,
    new Uint8Array([1]),
    mp4Number(video.pps.length, 2), video.pps
  ]);
  return mp4Box("avc1", [
    mp4Zeros(6), mp4Number(1, 2), mp4Zeros(16),
    mp4Number(video.width, 2), mp4Number(video.height, 2),
    mp4Number(4718592, 4), mp4Number(4718592, 4), mp4Zeros(4), mp4Number(1, 2),
    mp4Zeros(32), mp4Number(24, 2), mp4Number(65535, 2), config
  ]);
}
