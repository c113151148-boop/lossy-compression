/**
 * @file audio-reader.js - 找出影片檔案裡每一包聲音的位置與時間
 *
 * 只讀索引，不解開聲音，後面的 audio-copy.js 才能原封不動複製。
 * 支援兩大類檔案：
 *   MP4、MOV   從 moov 目錄讀取；分段存放的檔案還要讀每一份 moof
 *   WebM、MKV  從頭走過整個檔案，記下每一個資料塊
 * 兩類檔案最後都整理成同樣的格式：{ state, codec, track }，見 audioOpenTrack。
 */

/* ---------- MP4、MOV：讀取目錄 ---------- */

/**
 * 讀取 MP4、MOV 的聲音索引，完成後呼叫 onDone(result)，格式見 audioOpenTrack。
 * @param {File} file - 使用者選的檔案
 * @param {function} onDone - 完成後呼叫的函式
 * @param {function} onError - 失敗時呼叫的函式
 */
function mp4ReadAudio(file, onDone, onError) {
  mp4WalkFile(file, function (boxes) {
    const directories = []; // moov 與所有的 moof
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].name === "moov" || boxes[i].name === "moof") {
        directories.push(boxes[i]);
      }
    }
    const found = { result: null, trackId: 0, defaults: null, shift: 0, nextTime: 0 };

    // 讀完一份目錄，再讀下一份
    function readNext(index) {
      if (index === directories.length) {
        if (found.result === null) {
          onError();
          return;
        }
        onDone(found.result);
        return;
      }
      const box = directories[index];
      file.slice(box.start, box.end).arrayBuffer().then(function (buffer) {
        const bytes = new Uint8Array(buffer);
        try {
          if (box.name === "moov") {
            mp4ReadAudioDirectory(bytes, found);
          } else if (found.result !== null && found.result.track !== null) {
            mp4ReadAudioFragment(bytes, box.start, found);
          }
        } catch (error) {
          onError();
          return;
        }
        readNext(index + 1);
      }, onError);
    }
    readNext(0);
  });
}

/**
 * 在 moov 裡找第一條能複製的聲音，結果存進 found。
 * @param {Uint8Array} bytes - moov 盒子的內容
 * @param {Object} found - 目前找到的聲音資料，格式見 mp4ReadAudio
 */
function mp4ReadAudioDirectory(bytes, found) {
  const movie = mp4FindBox(bytes, { start: 0, end: bytes.length }, ["moov"]);
  const tracks = mp4ListTracks(bytes, movie, "soun");
  found.result = { state: "none", codec: "", track: null };
  for (let i = 0; i < tracks.length && found.result.track === null; i += 1) {
    found.result = mp4ReadAudioTrack(bytes, movie, tracks[i], found);
  }
}

/**
 * 讀出一條聲音軌道的格式，以及每一包的位置與時間。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} movie - moov 盒子的範圍
 * @param {Object} track - trak 盒子的範圍
 * @param {Object} found - 目前找到的聲音資料，格式見 mp4ReadAudio
 * @returns {Object} { state, codec, track }
 */
function mp4ReadAudioTrack(bytes, movie, track, found) {
  const table = mp4FindBox(bytes, track, ["mdia", "minf", "stbl"]);
  const mediaHeader = mp4FindBox(bytes, track, ["mdia", "mdhd"]);
  const timeScale = mp4ReadTimeScale(bytes, mediaHeader);
  const format = mp4ReadAudioFormat(bytes, table, timeScale);
  if (format.entry === null) {
    return { state: "unsupported", codec: format.codec, track: null };
  }

  // stts 記錄「連續幾包、每包多長」
  const shift = mp4ReadEditShift(bytes, movie, track, timeScale);
  const packets = mp4ListSamples(bytes, table);
  const timing = mp4FindBox(bytes, table, ["stts"]);
  const ruleCount = mp4ReadNumber(bytes, timing.start + 4, 4);
  let index = 0;
  let time = shift;
  for (let i = 0; i < ruleCount; i += 1) {
    const count = mp4ReadNumber(bytes, timing.start + 8 + i * 8, 4);
    const duration = mp4ReadNumber(bytes, timing.start + 12 + i * 8, 4);
    for (let j = 0; j < count && index < packets.length; j += 1) {
      packets[index].time = time;
      packets[index].duration = duration;
      time += duration;
      index += 1;
    }
  }

  const trackHeader = mp4FindBox(bytes, track, ["tkhd"]);
  let idAt = trackHeader.start + 12;
  if (bytes[trackHeader.start] === 1) {
    idAt = trackHeader.start + 20; // 第 1 版的時間欄位比較長
  }
  found.trackId = mp4ReadNumber(bytes, idAt, 4);
  found.defaults = mp4ReadFragmentDefaults(bytes, movie, found.trackId);
  found.shift = shift;
  found.nextTime = time;
  return {
    state: "copy",
    codec: format.codec,
    track: { codec: format.codec, entry: format.entry, timeScale: timeScale, packets: packets }
  };
}

/**
 * 讀出剪輯表 elst：聲音要延後多久、開頭要跳過多少。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} movie - moov 盒子的範圍
 * @param {Object} track - trak 盒子的範圍
 * @param {number} timeScale - 聲音軌道 1 秒有幾個時間單位
 * @returns {number} 第一包的開始時間；負數代表那一部分不會播出來
 */
function mp4ReadEditShift(bytes, movie, track, timeScale) {
  const list = mp4FindBox(bytes, track, ["edts", "elst"]);
  if (list === null) {
    return 0;
  }
  const movieScale = mp4ReadTimeScale(bytes, mp4FindBox(bytes, movie, ["mvhd"]));
  let fieldSize = 4;
  let noMedia = 0xffffffff; // 全部是 1 代表「這段沒有聲音」
  if (bytes[list.start] === 1) {
    fieldSize = 8;
    noMedia = mp4ReadNumber(new Uint8Array([255, 255, 255, 255, 255, 255, 255, 255]), 0, 8);
  }
  const count = mp4ReadNumber(bytes, list.start + 4, 4);
  let delay = 0;
  for (let i = 0; i < count; i += 1) {
    const at = list.start + 8 + i * (fieldSize * 2 + 4);
    const mediaTime = mp4ReadNumber(bytes, at + fieldSize, fieldSize);
    if (mediaTime !== noMedia) {
      return Math.round(delay * timeScale / movieScale) - mediaTime;
    }
    delay += mp4ReadNumber(bytes, at, fieldSize);
  }
  return 0;
}

/* ---------- MP4、MOV：判斷聲音格式 ---------- */

/** 不能直接複製的聲音格式，只用來顯示名稱 */
const MP4_AUDIO_NAMES = {
  "alac": "ALAC", "ac-3": "AC-3", "ec-3": "E-AC-3", "samr": "AMR", ".mp3": "MP3", "apac": "APAC",
  "sowt": "PCM", "twos": "PCM", "lpcm": "PCM", "ipcm": "PCM", "in24": "PCM", "fl32": "PCM", "raw ": "PCM"
};

/**
 * 讀出聲音格式。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} table - stbl 盒子（位置表）的範圍
 * @param {number} timeScale - 聲音軌道 1 秒有幾個時間單位
 * @returns {Object} { codec, entry }，不能放進 MP4 播放的格式，entry 是 null
 */
function mp4ReadAudioFormat(bytes, table, timeScale) {
  const description = mp4FindBox(bytes, table, ["stsd"]);
  const entry = mp4ListBoxes(bytes, description.start + 8, description.end)[0];
  const version = mp4ReadNumber(bytes, entry.start + 8, 2);
  let channels = mp4ReadNumber(bytes, entry.start + 16, 2);
  let sampleRate = mp4ReadNumber(bytes, entry.start + 24, 2);
  let childStart = entry.start + 28;
  if (version === 1) {
    childStart += 16; // MOV 的格式說明比 MP4 多幾個欄位
  } else if (version === 2) {
    channels = mp4ReadNumber(bytes, entry.start + 40, 4);
    sampleRate = timeScale;
    childStart += 36;
  }
  if (sampleRate === 0) {
    sampleRate = timeScale; // 超過 65535 時欄位放不下，會寫 0
  }
  const inside = { start: childStart, end: entry.end };

  let configName = "";
  let codec = entry.name;
  if (MP4_AUDIO_NAMES[entry.name] !== undefined) {
    codec = MP4_AUDIO_NAMES[entry.name];
  }
  if (entry.name === "mp4a") {
    configName = "esds";
    codec = "AAC";
  } else if (entry.name === "Opus") {
    configName = "dOps";
  } else if (entry.name === "fLaC") {
    configName = "dfLa";
    codec = "FLAC";
  }
  if (configName === "") {
    return { codec: codec, entry: null };
  }

  let config = mp4FindBox(bytes, inside, [configName]);
  if (config === null) {
    config = mp4FindBox(bytes, inside, ["wave", configName]); // MOV 會多包一層
  }
  if (config === null) {
    return { codec: codec, entry: null };
  }
  if (configName === "esds") {
    codec = mp4ReadEsdsCodec(bytes, config);
    if (codec === "") {
      return { codec: "未知", entry: null };
    }
  }
  const configBox = bytes.slice(config.start - 8, config.end);
  return { codec: codec, entry: audioBuildEntry(entry.name, channels, sampleRate, configBox) };
}

/**
 * mp4a 底下可能是 AAC 也可能是 MP3，要看 esds 裡的代號。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} config - esds 盒子的範圍
 * @returns {string} "AAC"、"MP3"，認不出來時是空字串
 */
function mp4ReadEsdsCodec(bytes, config) {
  let at = mp4SkipEsdsLength(bytes, config.start + 5);
  const flags = bytes[at + 2];
  at += 3;
  if ((flags & 0x80) !== 0) {
    at += 2;
  }
  if ((flags & 0x40) !== 0) {
    at += 1 + bytes[at];
  }
  if ((flags & 0x20) !== 0) {
    at += 2;
  }
  const type = bytes[mp4SkipEsdsLength(bytes, at + 1)];
  if (type === 0x40 || type === 0x66 || type === 0x67 || type === 0x68) {
    return "AAC";
  }
  if (type === 0x69 || type === 0x6b) {
    return "MP3";
  }
  return "";
}

/**
 * 跳過 esds 的長度欄位。它不固定幾個 byte，最高位是 1 代表後面還有。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 長度欄位的開頭
 * @returns {number} 長度欄位後面的位置
 */
function mp4SkipEsdsLength(bytes, start) {
  let at = start;
  while ((bytes[at] & 0x80) !== 0) {
    at += 1;
  }
  return at + 1;
}

/* ---------- MP4、MOV：分段存放的目錄（moof） ---------- */

/**
 * 讀出每一份 moof 省略不寫時要用的預設值。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} movie - moov 盒子的範圍
 * @param {number} trackId - 軌道編號
 * @returns {Object} { duration, size }
 */
function mp4ReadFragmentDefaults(bytes, movie, trackId) {
  const extend = mp4FindBox(bytes, movie, ["mvex"]);
  if (extend !== null) {
    const boxes = mp4ListBoxes(bytes, extend.start, extend.end);
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].name === "trex" && mp4ReadNumber(bytes, boxes[i].start + 4, 4) === trackId) {
        return {
          duration: mp4ReadNumber(bytes, boxes[i].start + 12, 4),
          size: mp4ReadNumber(bytes, boxes[i].start + 16, 4)
        };
      }
    }
  }
  return { duration: 0, size: 0 };
}

/**
 * 從一份 moof 找出屬於這條聲音軌道的部分。
 * @param {Uint8Array} bytes - moof 盒子的內容
 * @param {number} filePosition - 這份 moof 在檔案的哪裡
 * @param {Object} found - 目前找到的聲音資料，格式見 mp4ReadAudio
 */
function mp4ReadAudioFragment(bytes, filePosition, found) {
  const fragment = mp4FindBox(bytes, { start: 0, end: bytes.length }, ["moof"]);
  const boxes = mp4ListBoxes(bytes, fragment.start, fragment.end);
  for (let i = 0; i < boxes.length; i += 1) {
    if (boxes[i].name === "traf") {
      const header = mp4FindBox(bytes, boxes[i], ["tfhd"]);
      if (mp4ReadNumber(bytes, header.start + 4, 4) === found.trackId) {
        mp4ReadFragmentPackets(bytes, boxes[i], header, filePosition, found);
      }
    }
  }
}

/**
 * 讀出這一段共用的設定（起點、預設長度與大小），再逐一讀出每一包。
 * @param {Uint8Array} bytes - moof 盒子的內容
 * @param {Object} part - traf 盒子的範圍
 * @param {Object} header - tfhd 盒子的範圍
 * @param {number} filePosition - 這份 moof 在檔案的哪裡
 * @param {Object} found - 目前找到的聲音資料，格式見 mp4ReadAudio
 */
function mp4ReadFragmentPackets(bytes, part, header, filePosition, found) {
  // 旗標的每個位元代表某個欄位有沒有寫
  const flags = mp4ReadNumber(bytes, header.start + 1, 3);
  let at = header.start + 8;
  let base = filePosition;
  let duration = found.defaults.duration;
  let size = found.defaults.size;
  if ((flags & 0x1) !== 0) {
    base = mp4ReadNumber(bytes, at, 8);
    at += 8;
  }
  if ((flags & 0x2) !== 0) {
    at += 4;
  }
  if ((flags & 0x8) !== 0) {
    duration = mp4ReadNumber(bytes, at, 4);
    at += 4;
  }
  if ((flags & 0x10) !== 0) {
    size = mp4ReadNumber(bytes, at, 4);
  }

  const timeBox = mp4FindBox(bytes, part, ["tfdt"]);
  if (timeBox !== null) {
    let timeSize = 4;
    if (bytes[timeBox.start] === 1) {
      timeSize = 8;
    }
    found.nextTime = mp4ReadNumber(bytes, timeBox.start + 4, timeSize) + found.shift;
  }

  const boxes = mp4ListBoxes(bytes, part.start, part.end);
  let position = base;
  for (let i = 0; i < boxes.length; i += 1) {
    if (boxes[i].name === "trun") {
      position = mp4ReadFragmentRun(bytes, boxes[i], base, position, duration, size, found);
    }
  }
}

/**
 * 讀出連續的一串聲音包，加進 found。
 * @param {Uint8Array} bytes - moof 盒子的內容
 * @param {Object} run - trun 盒子的範圍
 * @param {number} base - 計算位置時的起點
 * @param {number} position - 沒有另外寫位置時，從檔案的哪裡開始
 * @param {number} defaultDuration - 每一包的預設長度
 * @param {number} defaultSize - 每一包的預設大小
 * @param {Object} found - 目前找到的聲音資料，格式見 mp4ReadAudio
 * @returns {number} 下一串在檔案的哪裡
 */
function mp4ReadFragmentRun(bytes, run, base, position, defaultDuration, defaultSize, found) {
  const flags = mp4ReadNumber(bytes, run.start + 1, 3);
  const count = mp4ReadNumber(bytes, run.start + 4, 4);
  let at = run.start + 8;
  let filePosition = position;
  if ((flags & 0x1) !== 0) {
    filePosition = base + mp4ReadNumber(bytes, at, 4);
    at += 4;
  }
  if ((flags & 0x4) !== 0) {
    at += 4;
  }
  for (let i = 0; i < count; i += 1) {
    let duration = defaultDuration;
    let size = defaultSize;
    if ((flags & 0x100) !== 0) {
      duration = mp4ReadNumber(bytes, at, 4);
      at += 4;
    }
    if ((flags & 0x200) !== 0) {
      size = mp4ReadNumber(bytes, at, 4);
      at += 4;
    }
    if ((flags & 0x400) !== 0) {
      at += 4;
    }
    if ((flags & 0x800) !== 0) {
      at += 4;
    }
    found.result.track.packets.push({ at: filePosition, size: size, time: found.nextTime, duration: duration });
    filePosition += size;
    found.nextTime += duration;
  }
  return filePosition;
}

/* ---------- WebM、MKV：走過整個檔案 ---------- */

/** 用到的元素代號 */
const MKV_SEGMENT = 0x18538067;
const MKV_INFO = 0x1549a966;
const MKV_TIME_SCALE = 0x2ad7b1;
const MKV_TRACKS = 0x1654ae6b;
const MKV_TRACK = 0xae;
const MKV_TRACK_NUMBER = 0xd7;
const MKV_TRACK_TYPE = 0x83;
const MKV_CODEC = 0x86;
const MKV_CODEC_SETTINGS = 0x63a2;
const MKV_CODEC_DELAY = 0x56aa;
const MKV_PACKING = 0x6d80;
const MKV_AUDIO = 0xe1;
const MKV_SAMPLE_RATE = 0xb5;
const MKV_CHANNELS = 0x9f;
const MKV_CLUSTER = 0x1f43b675;
const MKV_CLUSTER_TIME = 0xe7;
const MKV_SIMPLE_BLOCK = 0xa3;
const MKV_BLOCK_GROUP = 0xa0;
const MKV_BLOCK = 0xa1;

/** 裡面還有元素的元素，要走進去看；其他的看完就跳過。 */
const MKV_FOLDERS = [
  MKV_SEGMENT, MKV_INFO, MKV_TRACKS, MKV_TRACK, MKV_AUDIO, MKV_CLUSTER, MKV_BLOCK_GROUP
];

/**
 * 讀取不固定長度的數字。第一個 byte 前面有幾個 0，就代表後面還有幾個 byte。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} at - 從第幾個 byte 開始
 * @returns {Object} { value, size, isUnknown }，isUnknown 代表長度不明（直播錄影常見）
 */
function mkvReadLength(bytes, at) {
  let size = 1;
  let marker = 0x80;
  while (size <= 8 && (bytes[at] & marker) === 0) {
    marker = marker >> 1;
    size += 1;
  }
  if (size > 8) {
    throw new Error("WebM 或 MKV 檔案損壞。");
  }
  let value = bytes[at] & (marker - 1);
  let isUnknown = value === marker - 1;
  for (let i = 1; i < size; i += 1) {
    value = value * 256 + bytes[at + i];
    if (bytes[at + i] !== 255) {
      isUnknown = false;
    }
  }
  return { value: value, size: size, isUnknown: isUnknown };
}

/**
 * 讀取整個 WebM、MKV 檔案，找出第一條能複製的聲音。
 * @param {Uint8Array} bytes - 檔案內容
 * @returns {Object} { state, codec, track }，格式見 audioOpenTrack
 */
function mkvReadAudio(bytes) {
  const tracks = [];
  const blocks = [];        // 聲音與影片的所有資料塊
  let current = null;       // 正在讀的軌道
  let nanoseconds = 1000000; // 1 個時間單位是多少奈秒
  let clusterTime = 0;

  let at = 0;
  while (at + 2 <= bytes.length) {
    const idSize = mkvReadLength(bytes, at).size;
    const id = mp4ReadNumber(bytes, at, idSize);
    const length = mkvReadLength(bytes, at + idSize);
    const start = at + idSize + length.size;
    const end = start + length.value;

    if (id === MKV_TRACK) {
      current = { number: 0, type: 0, codec: "", settings: null, delay: 0, rate: 8000, channels: 1, isPacked: false };
      tracks.push(current);
    } else if (id === MKV_TIME_SCALE) {
      nanoseconds = mp4ReadNumber(bytes, start, length.value);
    } else if (id === MKV_CLUSTER_TIME) {
      clusterTime = mp4ReadNumber(bytes, start, length.value);
    } else if (id === MKV_SIMPLE_BLOCK || id === MKV_BLOCK) {
      blocks.push({ start: start, end: Math.min(end, bytes.length), clusterTime: clusterTime });
    } else if (current !== null) {
      mkvReadTrackField(bytes, id, start, length.value, current);
    }

    if (MKV_FOLDERS.indexOf(id) >= 0) {
      at = start; // 走進去
    } else {
      if (length.isUnknown) {
        throw new Error("WebM 或 MKV 檔案損壞。");
      }
      at = end; // 跳過
    }
  }

  let result = { state: "none", codec: "", track: null };
  for (let i = 0; i < tracks.length && result.track === null; i += 1) {
    if (tracks[i].type === 2) { // 2 是聲音
      result = mkvBuildTrack(bytes, tracks[i], blocks, nanoseconds);
    }
  }
  return result;
}

/**
 * 把一個元素的內容存進軌道資料。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} id - 元素代號
 * @param {number} start - 內容從第幾個 byte 開始
 * @param {number} size - 內容有幾個 byte
 * @param {Object} track - 要填入的軌道資料
 */
function mkvReadTrackField(bytes, id, start, size, track) {
  if (id === MKV_TRACK_NUMBER) {
    track.number = mp4ReadNumber(bytes, start, size);
  } else if (id === MKV_TRACK_TYPE) {
    track.type = mp4ReadNumber(bytes, start, size);
  } else if (id === MKV_CODEC) {
    for (let i = 0; i < size && bytes[start + i] !== 0; i += 1) {
      track.codec += String.fromCharCode(bytes[start + i]);
    }
  } else if (id === MKV_CODEC_SETTINGS) {
    track.settings = bytes.slice(start, start + size);
  } else if (id === MKV_CODEC_DELAY) {
    track.delay = mp4ReadNumber(bytes, start, size);
  } else if (id === MKV_CHANNELS) {
    track.channels = mp4ReadNumber(bytes, start, size);
  } else if (id === MKV_PACKING) {
    track.isPacked = true; // 資料另外壓縮或加密過
  } else if (id === MKV_SAMPLE_RATE) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + start, size);
    if (size === 8) {
      track.rate = view.getFloat64(0);
    } else {
      track.rate = view.getFloat32(0);
    }
    track.rate = Math.round(track.rate);
  }
}

/**
 * 從所有資料塊中挑出屬於這條聲音軌道的，算出每一包的位置與時間。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} track - 軌道資料
 * @param {Object[]} blocks - 檔案裡的所有資料塊
 * @param {number} nanoseconds - 1 個時間單位是多少奈秒
 * @returns {Object} { state, codec, track }
 */
function mkvBuildTrack(bytes, track, blocks, nanoseconds) {
  const format = mkvBuildFormat(track);
  if (format.entry === null || track.isPacked) {
    return { state: "unsupported", codec: format.codec, track: null };
  }

  const scale = format.timeScale;
  const packets = [];
  let nextTime = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    const number = mkvReadLength(bytes, blocks[i].start);
    if (number.value === track.number) {
      const at = blocks[i].start + number.size;
      let offset = mp4ReadNumber(bytes, at, 2); // 和這一群開頭的時間差，可以是負數
      if (offset >= 32768) {
        offset -= 65536;
      }
      const seconds = ((blocks[i].clusterTime + offset) * nanoseconds - track.delay) / 1e9;
      const time = Math.round(seconds * scale);
      // 檔案裡的時間只精確到千分之一秒。差距很小時直接接在前一包後面，才不會有微小的空隙
      if (packets.length === 0 || time - nextTime > scale * 0.05) {
        nextTime = time;
      }
      const pieces = mkvSplitBlock(bytes, at + 2, blocks[i].end);
      for (let j = 0; j < pieces.length; j += 1) {
        const duration = mkvPacketDuration(bytes, format, pieces[j]);
        packets.push({ at: pieces[j].at, size: pieces[j].size, time: nextTime, duration: duration });
        nextTime += duration;
      }
    }
  }
  return {
    state: "copy",
    codec: format.codec,
    track: { codec: format.codec, entry: format.entry, timeScale: scale, packets: packets }
  };
}

/* ---------- WebM、MKV：判斷聲音格式 ---------- */

/**
 * 把 WebM、MKV 的格式說明改寫成 MP4 的寫法。
 * @param {Object} track - 軌道資料
 * @returns {Object} { codec, timeScale, entry }，不能放進 MP4 時 entry 是 null
 */
function mkvBuildFormat(track) {
  if (track.codec === "A_OPUS" && track.settings !== null) {
    return {
      codec: "Opus", timeScale: 48000,
      entry: audioBuildEntry("Opus", track.channels, 48000, audioBuildOpusConfig(track.settings))
    };
  }
  if (track.codec === "A_AAC" && track.settings !== null) {
    return {
      codec: "AAC", timeScale: track.rate,
      entry: audioBuildEntry("mp4a", track.channels, track.rate, audioBuildEsds(0x40, track.settings))
    };
  }
  if (track.codec === "A_MPEG/L3") {
    return {
      codec: "MP3", timeScale: track.rate,
      entry: audioBuildEntry("mp4a", track.channels, track.rate, audioBuildEsds(0x6b, null))
    };
  }
  let name = track.codec.replace("A_", "");
  if (name === "VORBIS") {
    name = "Vorbis";
  }
  return { codec: name, timeScale: 0, entry: null };
}

/* ---------- WebM、MKV：拆開資料塊 ---------- */

/**
 * 拆開一個資料塊。裡面可能裝了好幾包，用三種方式記錄每包的大小。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} at - 旗標的位置
 * @param {number} end - 資料塊的結尾
 * @returns {Object[]} 每一項是 { at, size }
 */
function mkvSplitBlock(bytes, at, end) {
  const packing = (bytes[at] >> 1) & 3;
  if (packing === 0) {
    return [{ at: at + 1, size: end - at - 1 }];
  }
  const count = bytes[at + 1] + 1;
  const sizes = [];
  let position = at + 2;
  let total = 0;
  if (packing === 1) {
    // 方式一：把連續的 byte 加起來，遇到小於 255 的就結束
    for (let i = 0; i < count - 1; i += 1) {
      let size = 0;
      while (bytes[position] === 255) {
        size += 255;
        position += 1;
      }
      size += bytes[position];
      position += 1;
      sizes.push(size);
      total += size;
    }
  } else if (packing === 3) {
    // 方式三：第一包寫大小，之後只寫和前一包的差
    let size = 0;
    for (let i = 0; i < count - 1; i += 1) {
      const number = mkvReadLength(bytes, position);
      position += number.size;
      if (i === 0) {
        size = number.value;
      } else {
        size += number.value - (Math.pow(2, 7 * number.size - 1) - 1);
      }
      sizes.push(size);
      total += size;
    }
  } else {
    // 方式二：每包一樣大
    for (let i = 0; i < count - 1; i += 1) {
      sizes.push((end - position) / count);
      total += (end - position) / count;
    }
  }
  sizes.push(end - position - total); // 最後一包就是剩下的

  const pieces = [];
  for (let i = 0; i < sizes.length; i += 1) {
    pieces.push({ at: position, size: sizes[i] });
    position += sizes[i];
  }
  return pieces;
}

/**
 * 算出一包聲音有多長。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} format - 聲音格式，由 mkvBuildFormat 產生
 * @param {Object} piece - 這一包的位置 { at, size }
 * @returns {number} 長度，以 timeScale 為單位
 */
function mkvPacketDuration(bytes, format, piece) {
  if (format.codec === "AAC") {
    return 1024;
  }
  if (format.codec === "MP3") {
    if (format.timeScale < 32000) {
      return 576;
    }
    return 1152;
  }
  // Opus 把長度寫在第一個 byte
  const kind = bytes[piece.at] >> 3;
  let frame = 0;
  if (kind < 12) {
    frame = [480, 960, 1920, 2880][kind & 3];
  } else if (kind < 16) {
    frame = [480, 960][kind & 1];
  } else {
    frame = [120, 240, 480, 960][kind & 3];
  }
  const packing = bytes[piece.at] & 3;
  if (packing === 0) {
    return frame;
  }
  if (packing === 3) {
    return frame * (bytes[piece.at + 1] & 63);
  }
  return frame * 2;
}
