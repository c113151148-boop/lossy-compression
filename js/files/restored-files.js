/**
 * @file restored-files.js - 把還原的結果存成檔案：照片用 PNG，影片用 AVI
 *
 * 下載的檔案要能忠實保留解壓縮的結果，所以選用不會再失真的格式。
 *   PNG  這裡只使用「不壓縮」的存法，程式比較短，檔案會比較大。
 *   AVI  直接存放每一幀的 YUV 像素與未壓縮的聲音，檔案很大。
 */

/* ---------- PNG ---------- */

/**
 * 把影像存成 PNG。
 * @param {Object} image - 影像 { width, height, data }，data 是 RGBA 像素
 * @returns {Uint8Array} 完整的 .png 檔案內容
 */
function pngWrite(image) {
  const rowSize = 1 + image.width * 3;
  const raw = new Uint8Array(rowSize * image.height);
  for (let y = 0; y < image.height; y += 1) {
    let to = y * rowSize + 1; // 每列第一個 byte 是 0，代表不使用濾波
    for (let x = 0; x < image.width; x += 1) {
      const from = (y * image.width + x) * 4;
      raw[to] = image.data[from];
      raw[to + 1] = image.data[from + 1];
      raw[to + 2] = image.data[from + 2];
      to += 3;
    }
  }

  // 每段最多 65535 bytes，依序存放
  const parts = [new Uint8Array([0x78, 0x01])];
  for (let start = 0; start < raw.length; start += 65535) {
    const end = Math.min(start + 65535, raw.length);
    const size = end - start;
    let isLast = 0;
    if (end === raw.length) {
      isLast = 1;
    }
    parts.push(new Uint8Array([isLast, size & 255, size >> 8, ~size & 255, (~size >> 8) & 255]));
    parts.push(raw.subarray(start, end));
  }
  parts.push(mp4Number(pngAdler(raw), 4));

  const header = mp4Join([
    mp4Number(image.width, 4), mp4Number(image.height, 4), new Uint8Array([8, 2, 0, 0, 0])
  ]);
  return mp4Join([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", mp4Join(parts)),
    pngChunk("IEND", new Uint8Array(0))
  ]);
}

/**
 * 組出 PNG 的一個區段：長度 + 名稱 + 內容 + 驗證碼。
 * @param {string} name - 4 個字母的名稱
 * @param {Uint8Array} content - 區段的內容
 * @returns {Uint8Array} 區段
 */
function pngChunk(name, content) {
  const body = mp4Join([mp4Text(name), content]);
  return mp4Join([mp4Number(content.length, 4), body, mp4Number(pngCrc(body), 4)]);
}

/**
 * 建立 CRC32 的查詢表。CRC32 是 PNG 用來檢查資料有沒有損壞的驗證碼。
 * @returns {Uint32Array} 256 個值
 */
function createCrcTable() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((value & 1) === 1) {
        value = 0xedb88320 ^ (value >>> 1);
      } else {
        value = value >>> 1;
      }
    }
    table[i] = value;
  }
  return table;
}

/** CRC32 的查詢表，程式載入時只算一次。 */
const PNG_CRC_TABLE = createCrcTable();

/**
 * 算出一段資料的 CRC32。
 * @param {Uint8Array} bytes - 資料
 * @returns {number} 驗證碼
 */
function pngCrc(bytes) {
  let value = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    value = PNG_CRC_TABLE[(value ^ bytes[i]) & 255] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/**
 * 算出一段資料的 Adler32：另一種驗證碼，用在 PNG 的影像資料結尾。
 * @param {Uint8Array} bytes - 資料
 * @returns {number} 驗證碼
 */
function pngAdler(bytes) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return b * 65536 + a;
}

/* ---------- AVI ---------- */

/**
 * 把數字寫成 count 個 byte，低位在前（和 MP4 相反）。
 * @param {number} value - 0 以上的整數
 * @param {number} count - 要用幾個 byte
 * @returns {Uint8Array} 寫好的 byte
 */
function aviNumber(value, count) {
  return mp4Number(value, count).reverse();
}

/**
 * 組出盒子的開頭：4 個字母的名稱 + 內容長度。
 * @param {string} name - 4 個字母的名稱
 * @param {number} size - 內容有幾個 byte
 * @returns {Uint8Array} 8 個 byte
 */
function aviChunkHeader(name, size) {
  return mp4Join([mp4Text(name), aviNumber(size, 4)]);
}

/**
 * 組出一個完整的盒子。
 * @param {string} name - 4 個字母的名稱
 * @param {Uint8Array} content - 盒子的內容
 * @returns {Uint8Array} 盒子
 */
function aviChunk(name, content) {
  return mp4Join([aviChunkHeader(name, content.length), content]);
}

/**
 * 組出 LIST，也就是「裡面還有盒子」的盒子。
 * @param {string} name - 4 個字母的名稱
 * @param {Uint8Array} content - 盒子的內容
 * @returns {Uint8Array} 盒子
 */
function aviList(name, content) {
  return aviChunk("LIST", mp4Join([mp4Text(name), content]));
}

/**
 * 建立 AVI。frames 的每一項是 { y, u, v }。
 * 結果是依序排列的小段資料，交給 Blob 合併，避免一次配置幾百 MB 的連續記憶體。
 * @param {Object} clip - 還原後的影片 { width, height, fps, frames }
 * @param {Object} pcm - 未壓縮的聲音，由 audioToPcm 產生；沒有聲音時是 null
 * @returns {Array} 依序排列的資料
 */
function aviWrite(clip, pcm) {
  const frameSize = clip.width * clip.height * 3 / 2;
  const body = [];        // 畫面與聲音的資料
  const index = [];       // 每一段資料在哪裡
  let position = 4;       // 從 movi 這個名稱開始算的位置

  // 加入一段資料，同時記進索引
  function addChunk(name, parts, size) {
    body.push(aviChunkHeader(name, size));
    for (let i = 0; i < parts.length; i += 1) {
      body.push(parts[i]);
    }
    index.push(mp4Join([mp4Text(name), aviNumber(16, 4), aviNumber(position, 4), aviNumber(size, 4)]));
    position += 8 + size;
  }

  for (let i = 0; i < clip.frames.length; i += 1) {
    const frame = clip.frames[i];
    addChunk("00db", [frame.y, frame.u, frame.v], frameSize);
    if (pcm !== null) {
      // 每一幀後面接著放同一段時間的聲音
      const from = Math.round(i / clip.fps * pcm.rate) * pcm.channels;
      const to = Math.round((i + 1) / clip.fps * pcm.rate) * pcm.channels;
      const part = pcm.data.subarray(from, to);
      addChunk("01wb", [part], part.byteLength);
    }
  }

  const headers = aviBuildHeaders(clip, pcm, frameSize);
  const indexChunk = aviChunk("idx1", mp4Join(index));
  const riffSize = 4 + headers.length + 8 + position + indexChunk.length;
  return [aviChunkHeader("RIFF", riffSize), mp4Text("AVI "), headers,
    aviChunkHeader("LIST", position), mp4Text("movi")].concat(body, [indexChunk]);
}

/**
 * 組出檔頭：整支影片的資訊，加上畫面與聲音各自的說明。
 * @param {Object} clip - 還原後的影片 { width, height, fps, frames }
 * @param {Object} pcm - 未壓縮的聲音，由 audioToPcm 產生；沒有聲音時是 null
 * @param {number} frameSize - 一幀未壓縮的畫面有幾個 byte
 * @returns {Uint8Array} hdrl 盒子
 */
function aviBuildHeaders(clip, pcm, frameSize) {
  let bytesPerSecond = Math.round(frameSize * clip.fps);
  let streamCount = 1;
  const streams = [aviBuildVideoStream(clip, frameSize)];
  if (pcm !== null) {
    bytesPerSecond += pcm.rate * pcm.channels * 2;
    streamCount = 2;
    streams.push(aviBuildAudioStream(clip, pcm));
  }
  const mainHeader = aviChunk("avih", mp4Join([
    aviNumber(Math.round(1000000 / clip.fps), 4), aviNumber(bytesPerSecond, 4),
    aviNumber(0, 4), aviNumber(0x110, 4), // 有索引，而且畫面與聲音交錯存放
    aviNumber(clip.frames.length, 4), aviNumber(0, 4), aviNumber(streamCount, 4),
    aviNumber(frameSize, 4), aviNumber(clip.width, 4), aviNumber(clip.height, 4), mp4Zeros(16)
  ]));
  return aviList("hdrl", mp4Join([mainHeader].concat(streams)));
}

/**
 * 組出畫面的說明：幀率、大小、像素格式。
 * @param {Object} clip - 還原後的影片 { width, height, fps, frames }
 * @param {number} frameSize - 一幀未壓縮的畫面有幾個 byte
 * @returns {Uint8Array} strl 盒子
 */
function aviBuildVideoStream(clip, frameSize) {
  // 用分數表示幀率，29.97 這類小數也能精確記錄
  const rateScale = 1000;
  const header = aviChunk("strh", mp4Join([
    mp4Text("vids"), mp4Text("I420"), mp4Zeros(12),
    aviNumber(rateScale, 4), aviNumber(Math.round(clip.fps * rateScale), 4),
    aviNumber(0, 4), aviNumber(clip.frames.length, 4),
    aviNumber(frameSize, 4), aviNumber(10000, 4), aviNumber(0, 4),
    mp4Zeros(4), aviNumber(clip.width, 2), aviNumber(clip.height, 2)
  ]));
  const format = aviChunk("strf", mp4Join([
    aviNumber(40, 4), aviNumber(clip.width, 4), aviNumber(clip.height, 4), aviNumber(1, 2),
    aviNumber(12, 2), mp4Text("I420"), aviNumber(frameSize, 4), mp4Zeros(16)
  ]));
  return aviList("strl", mp4Join([header, format]));
}

/**
 * 組出聲音的說明：聲道數、取樣率、每個樣本幾個位元。
 * @param {Object} clip - 還原後的影片 { width, height, fps, frames }
 * @param {Object} pcm - 未壓縮的聲音，由 audioToPcm 產生；沒有聲音時是 null
 * @returns {Uint8Array} strl 盒子
 */
function aviBuildAudioStream(clip, pcm) {
  const blockSize = pcm.channels * 2; // 同一個時間點所有聲道的樣本，每個 2 bytes
  const bytesPerSecond = pcm.rate * blockSize;
  const header = aviChunk("strh", mp4Join([
    mp4Text("auds"), mp4Zeros(16),
    aviNumber(blockSize, 4), aviNumber(bytesPerSecond, 4),
    aviNumber(0, 4), aviNumber(pcm.data.length / pcm.channels, 4),
    aviNumber(Math.ceil(bytesPerSecond / clip.fps), 4), aviNumber(10000, 4), aviNumber(blockSize, 4),
    mp4Zeros(8)
  ]));
  const format = aviChunk("strf", mp4Join([
    aviNumber(1, 2), aviNumber(pcm.channels, 2), aviNumber(pcm.rate, 4), // 1 代表 PCM
    aviNumber(bytesPerSecond, 4), aviNumber(blockSize, 2), aviNumber(16, 2)
  ]));
  return aviList("strl", mp4Join([header, format]));
}
