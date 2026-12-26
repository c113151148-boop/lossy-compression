/**
 * @file mp4-reader.js - 讀取 MP4：找出盒子、每一幀的資料與影片資訊
 *
 * 解壓縮時用 mp4Read 取出每一幀，再交給 H.264 解碼器。
 * 壓縮時用 mp4ReadInfo 讀出原影片的編碼與幀率，顯示在對比區。
 */

/* ---------- 盒子 ---------- */

/**
 * 從 at 開始讀 count 個 byte，組成一個數字，高位在前。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} at - 從第幾個 byte 開始
 * @param {number} count - 要讀幾個 byte
 * @returns {number} 0 以上的整數
 */
function mp4ReadNumber(bytes, at, count) {
  let value = 0;
  for (let i = 0; i < count; i += 1) {
    value = value * 256 + bytes[at + i];
  }
  return value;
}

/**
 * 讀出 4 個字母的名稱。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} at - 從第幾個 byte 開始
 * @returns {string} 名稱
 */
function mp4ReadName(bytes, at) {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/**
 * 列出一段範圍裡的所有盒子，不往裡面找。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 範圍的開頭
 * @param {number} end - 範圍的結尾
 * @returns {Object[]} 每一項是 { name, start, end }，範圍只包含盒子的內容
 */
function mp4ListBoxes(bytes, start, end) {
  const boxes = [];
  let at = start;
  while (at + 8 <= end) {
    let size = mp4ReadNumber(bytes, at, 4);
    let headerSize = 8;
    const name = mp4ReadName(bytes, at + 4);
    if (size === 1) {
      size = mp4ReadNumber(bytes, at + 8, 8); // 超大盒子用 8 bytes 記長度
      headerSize = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < headerSize || at + size > end) {
      break; // 檔案不完整
    }
    boxes.push({ name: name, start: at + headerSize, end: at + size });
    at += size;
  }
  return boxes;
}

/**
 * 沿著路徑一層層找盒子。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} parent - 從哪個盒子裡面開始找
 * @param {string[]} path - 盒子的名稱，例如 ["mdia", "minf", "stbl"]
 * @returns {Object|null} 盒子的範圍，找不到時是 null
 */
function mp4FindBox(bytes, parent, path) {
  let current = parent;
  for (let i = 0; i < path.length; i += 1) {
    const boxes = mp4ListBoxes(bytes, current.start, current.end);
    let found = null;
    for (let j = 0; j < boxes.length && found === null; j += 1) {
      if (boxes[j].name === path[i]) {
        found = boxes[j];
      }
    }
    if (found === null) {
      return null;
    }
    current = found;
  }
  return current;
}

/**
 * 和 mp4FindBox 相同，但找不到時直接說明原因，用在不能缺少的盒子。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} parent - 從哪個盒子裡面開始找
 * @param {string[]} path - 盒子的名稱
 * @returns {Object} 盒子的範圍
 */
function mp4RequireBox(bytes, parent, path) {
  const box = mp4FindBox(bytes, parent, path);
  if (box === null) {
    throw new Error("MP4 檔案不完整，目錄裡缺少 " + path[path.length - 1] + "。");
  }
  return box;
}

/**
 * 列出某一種軌道。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} movie - moov 盒子的範圍
 * @param {string} kind - "vide" 是畫面，"soun" 是聲音
 * @returns {Object[]} trak 盒子的範圍
 */
function mp4ListTracks(bytes, movie, kind) {
  const boxes = mp4ListBoxes(bytes, movie.start, movie.end);
  const tracks = [];
  for (let i = 0; i < boxes.length; i += 1) {
    if (boxes[i].name === "trak") {
      const handler = mp4FindBox(bytes, boxes[i], ["mdia", "hdlr"]);
      if (handler !== null && mp4ReadName(bytes, handler.start + 8) === kind) {
        tracks.push(boxes[i]);
      }
    }
  }
  return tracks;
}

/**
 * 讀出「1 秒有幾個時間單位」。mvhd 與 mdhd 的格式相同，第 1 版的時間欄位比較長。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} header - mvhd 或 mdhd 盒子的範圍
 * @returns {number} 1 秒有幾個時間單位
 */
function mp4ReadTimeScale(bytes, header) {
  if (bytes[header.start] === 1) {
    return mp4ReadNumber(bytes, header.start + 20, 4);
  }
  return mp4ReadNumber(bytes, header.start + 12, 4);
}

/**
 * 依照目錄列出每一幀（或每一包聲音）的位置與大小。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} table - stbl 盒子（位置表）的範圍
 * @returns {Object[]} 每一項是 { at, size }
 */
function mp4ListSamples(bytes, table) {
  const sizeBox = mp4RequireBox(bytes, table, ["stsz"]);
  const chunkBox = mp4RequireBox(bytes, table, ["stsc"]);
  let offsetBox = mp4FindBox(bytes, table, ["stco"]);
  let offsetSize = 4;
  if (offsetBox === null) {
    offsetBox = mp4RequireBox(bytes, table, ["co64"]);
    offsetSize = 8;
  }
  const fixedSize = mp4ReadNumber(bytes, sizeBox.start + 4, 4);
  const sampleCount = mp4ReadNumber(bytes, sizeBox.start + 8, 4);
  const chunkCount = mp4ReadNumber(bytes, offsetBox.start + 4, 4);
  const ruleCount = mp4ReadNumber(bytes, chunkBox.start + 4, 4);

  const samples = [];
  let rule = 0;
  for (let chunk = 1; chunk <= chunkCount; chunk += 1) {
    // stsc 記錄「從第幾個區段開始，每段有幾幀」
    if (rule + 1 < ruleCount &&
        mp4ReadNumber(bytes, chunkBox.start + 8 + (rule + 1) * 12, 4) === chunk) {
      rule += 1;
    }
    const samplesInChunk = mp4ReadNumber(bytes, chunkBox.start + 8 + rule * 12 + 4, 4);
    let at = mp4ReadNumber(bytes, offsetBox.start + 8 + (chunk - 1) * offsetSize, offsetSize);
    for (let i = 0; i < samplesInChunk && samples.length < sampleCount; i += 1) {
      let size = fixedSize;
      if (fixedSize === 0) {
        size = mp4ReadNumber(bytes, sizeBox.start + 12 + samples.length * 4, 4);
      }
      samples.push({ at: at, size: size });
      at += size;
    }
  }
  return samples;
}

/**
 * 列出檔案最外層的盒子，完成後呼叫 onDone(boxes)。
 * 每一項是 { name, start, end }，範圍包含盒子的名稱與長度。
 * 只讀每個盒子開頭的 16 bytes，再大的檔案也很快。
 * @param {File} file - 使用者選的檔案
 * @param {function} onDone - 完成後呼叫的函式
 */
function mp4WalkFile(file, onDone) {
  const boxes = [];
  // 沒有更多盒子了
  function finish() {
    onDone(boxes);
  }
  // 讀出 position 的盒子，再往下一個前進
  function readBoxAt(position) {
    if (position + 8 > file.size) {
      finish();
      return;
    }
    file.slice(position, position + 16).arrayBuffer().then(function (buffer) {
      const header = new Uint8Array(buffer);
      let size = mp4ReadNumber(header, 0, 4);
      const name = mp4ReadName(header, 4);
      if (size === 1 && header.length === 16) {
        size = mp4ReadNumber(header, 8, 8);
      }
      if (size === 0) {
        size = file.size - position;
      }
      if (size < 8) {
        finish(); // 不是 MP4，或檔案損壞
        return;
      }
      boxes.push({ name: name, start: position, end: position + size });
      readBoxAt(position + size);
    }, finish);
  }
  readBoxAt(0);
}

/* ---------- 取出每一幀 ---------- */

/**
 * 讀取整個 MP4，取出畫面軌道。
 * @param {Uint8Array} bytes - 檔案內容
 * @returns {Object} { fps, sps, pps, nals }，nals 是每一幀的壓縮資料
 */
function mp4Read(bytes) {
  const file = { start: 0, end: bytes.length };
  const movie = mp4FindBox(bytes, file, ["moov"]);
  if (movie === null) {
    throw new Error("這不是完整的 MP4 檔案。");
  }

  const tracks = mp4ListTracks(bytes, movie, "vide");
  if (tracks.length === 0) {
    throw new Error("這個 MP4 裡沒有影片。");
  }
  return mp4ReadVideoTrack(bytes, tracks[0]);
}

/**
 * 讀出畫面軌道的設定與每一幀的資料。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} track - trak 盒子的範圍
 * @returns {Object} { fps, sps, pps, nals }
 */
function mp4ReadVideoTrack(bytes, track) {
  const table = mp4RequireBox(bytes, track, ["mdia", "minf", "stbl"]);
  const description = mp4RequireBox(bytes, table, ["stsd"]);
  const entries = mp4ListBoxes(bytes, description.start + 8, description.end);
  if (entries.length === 0 || entries[0].name !== "avc1") {
    throw new Error("這支影片不是用 H.264 壓縮的。");
  }
  // avc1 前 78 bytes 是固定欄位，後面才是 avcC
  const config = mp4RequireBox(bytes, { start: entries[0].start + 78, end: entries[0].end }, ["avcC"]);
  const lengthSize = (bytes[config.start + 4] & 3) + 1;
  const spsLength = mp4ReadNumber(bytes, config.start + 6, 2);
  const spsStart = config.start + 8;
  const ppsLength = mp4ReadNumber(bytes, spsStart + spsLength + 1, 2);
  const ppsStart = spsStart + spsLength + 3;

  const mediaHeader = mp4RequireBox(bytes, track, ["mdia", "mdhd"]);
  const timing = mp4RequireBox(bytes, table, ["stts"]);
  const frameDuration = mp4ReadNumber(bytes, timing.start + 12, 4);

  return {
    fps: mp4ReadTimeScale(bytes, mediaHeader) / frameDuration,
    sps: bytes.slice(spsStart, spsStart + spsLength),
    pps: bytes.slice(ppsStart, ppsStart + ppsLength),
    nals: mp4ReadSamples(bytes, table, lengthSize)
  };
}

/**
 * 取出每一幀裡面的 I 幀或 P 幀資料。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} table - stbl 盒子（位置表）的範圍
 * @param {number} lengthSize - NAL 前面的長度欄位有幾個 byte
 * @returns {Uint8Array[]} 每一幀的壓縮資料
 */
function mp4ReadSamples(bytes, table, lengthSize) {
  const samples = mp4ListSamples(bytes, table);
  const nals = [];
  for (let i = 0; i < samples.length; i += 1) {
    mp4CollectFrameNal(bytes, samples[i].at, samples[i].at + samples[i].size, lengthSize, nals);
  }
  return nals;
}

/**
 * 一幀可能由好幾個 NAL 組成，只留下 I 幀與 P 幀的內容。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {number} start - 這一幀從第幾個 byte 開始
 * @param {number} end - 這一幀到第幾個 byte 結束
 * @param {number} lengthSize - NAL 前面的長度欄位有幾個 byte
 * @param {Uint8Array[]} nals - 收集結果的陣列
 */
function mp4CollectFrameNal(bytes, start, end, lengthSize, nals) {
  let at = start;
  while (at + lengthSize < end) {
    const length = mp4ReadNumber(bytes, at, lengthSize);
    const type = bytes[at + lengthSize] & 31;
    if (type === 1 || type === 5) {
      nals.push(bytes.slice(at + lengthSize, at + lengthSize + length));
    }
    at += lengthSize + length;
  }
}

/* ---------- 讀取編碼與幀率 ---------- */

/** 常見的影片編碼代號 */
const MP4_CODEC_NAMES = {
  avc1: "H.264", avc3: "H.264", hvc1: "H.265（HEVC）", hev1: "H.265（HEVC）",
  av01: "AV1", vp09: "VP9", mp4v: "MPEG-4"
};

/**
 * 讀取影片資訊，完成後呼叫 onDone(info)。
 * info 是 { codec, fps, frameCount }；不是 MP4 或讀不到時是 null。
 * @param {File} file - 使用者選的檔案
 * @param {function} onDone - 完成後呼叫的函式
 */
function mp4ReadInfo(file, onDone) {
  mp4WalkFile(file, function (boxes) {
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].name === "moov") {
        file.slice(boxes[i].start, boxes[i].end).arrayBuffer().then(function (content) {
          onDone(mp4SafeSummary(new Uint8Array(content)));
        });
        return;
      }
    }
    onDone(null); // 找到結尾都沒有 moov
  });
}

/**
 * 整理影片資訊。目錄損壞時不影響壓縮，只是沒有資訊可以顯示。
 * @param {Uint8Array} bytes - moov 盒子的內容
 * @returns {Object|null} { codec, fps, frameCount }，讀不到時是 null
 */
function mp4SafeSummary(bytes) {
  try {
    return mp4SummarizeMovie(bytes);
  } catch (error) {
    return null;
  }
}

/**
 * 在目錄裡找到畫面的軌道並整理資訊。
 * @param {Uint8Array} bytes - moov 盒子的內容
 * @returns {Object} { codec, fps, frameCount }
 */
function mp4SummarizeMovie(bytes) {
  const movie = mp4FindBox(bytes, { start: 0, end: bytes.length }, ["moov"]);
  const info = { codec: "", fps: 0, frameCount: 0 };
  const tracks = mp4ListTracks(bytes, movie, "vide");
  if (tracks.length > 0) {
    mp4SummarizeVideo(bytes, tracks[0], info);
  }
  return info;
}

/**
 * 讀出畫面的編碼、總幀數與平均幀率，填進 info。
 * @param {Uint8Array} bytes - 檔案內容
 * @param {Object} track - trak 盒子的範圍
 * @param {Object} info - 要填入的資訊
 */
function mp4SummarizeVideo(bytes, track, info) {
  const table = mp4FindBox(bytes, track, ["mdia", "minf", "stbl"]);
  const description = mp4FindBox(bytes, table, ["stsd"]);
  const entry = mp4ListBoxes(bytes, description.start + 8, description.end)[0];
  info.codec = entry.name;
  if (MP4_CODEC_NAMES[entry.name] !== undefined) {
    info.codec = MP4_CODEC_NAMES[entry.name];
  }

  const mediaHeader = mp4FindBox(bytes, track, ["mdia", "mdhd"]);
  const timeScale = mp4ReadTimeScale(bytes, mediaHeader);

  // stts 記錄「連續幾幀、每幀多長」，全部加起來就能算出平均幀率
  const timing = mp4FindBox(bytes, table, ["stts"]);
  const entryCount = mp4ReadNumber(bytes, timing.start + 4, 4);
  let duration = 0;
  for (let i = 0; i < entryCount; i += 1) {
    const count = mp4ReadNumber(bytes, timing.start + 8 + i * 8, 4);
    info.frameCount += count;
    duration += count * mp4ReadNumber(bytes, timing.start + 12 + i * 8, 4);
  }
  if (duration > 0) {
    info.fps = info.frameCount * timeScale / duration;
  }
}
