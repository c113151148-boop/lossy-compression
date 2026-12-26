/**
 * @file main.js - 網站的起點：切換畫面、切換主題，最後啟動每一個功能
 *
 * 四個畫面都寫在 index.html 裡，同一時間只顯示一個。
 * 目前的畫面記在網址的 # 後面，重新整理或按上一頁都會回到正確的畫面。
 */

/* ---------- 切換畫面 ---------- */

/** 網站的四個畫面。section 是它屬於照片還是影片。 */
const VIEWS = [
  { name: "photo", section: "photo" },        // 照片壓縮
  { name: "photo-unpack", section: "photo" }, // 照片解壓縮
  { name: "video", section: "video" },        // 影片壓縮
  { name: "video-unpack", section: "video" }  // 影片解壓縮
];

/**
 * 找出名稱對應的畫面；找不到時回到第一個。
 * @param {string} name - 畫面名稱
 * @returns {Object} VIEWS 裡的一項
 */
function findView(name) {
  for (let i = 0; i < VIEWS.length; i += 1) {
    if (VIEWS[i].name === name) {
      return VIEWS[i];
    }
  }
  return VIEWS[0];
}

/**
 * 標示連結是不是目前所在的位置，外觀由 style.css 決定。
 * @param {string} linkId - 連結的 id
 * @param {boolean} isCurrent - 是不是目前的位置
 */
function markCurrent(linkId, isCurrent) {
  if (isCurrent) {
    byId(linkId).setAttribute("aria-current", "page");
  } else {
    byId(linkId).removeAttribute("aria-current");
  }
}

/**
 * 切換到指定的畫面。
 * @param {string} name - 畫面名稱
 */
function showView(name) {
  const current = findView(name);
  for (let i = 0; i < VIEWS.length; i += 1) {
    const isCurrent = VIEWS[i] === current;
    setVisible("view-" + VIEWS[i].name, isCurrent);
    markCurrent("mode-" + VIEWS[i].name, isCurrent);
  }
  const sections = ["photo", "video"];
  for (let i = 0; i < sections.length; i += 1) {
    const isCurrent = sections[i] === current.section;
    setVisible("page-" + sections[i], isCurrent);
    markCurrent("link-" + sections[i], isCurrent);
  }

  // 離開的畫面不要繼續播放
  byId("video-original").pause();
  byId("video-restored").pause();
  stopUnpackPlayback();

  if (window.location.hash !== "#" + current.name) {
    window.location.hash = current.name;
  }
  window.scrollTo(0, 0);
  drawAllArt();
}

/** 依照網址 # 後面的文字切換，重新整理後才會留在同一個畫面。 */
function showViewFromAddress() {
  showView(window.location.hash.slice(1));
}

/* ---------- 深色與淺色主題 ---------- */

/** 主題存在瀏覽器裡使用的名稱。 */
const THEME_STORAGE_KEY = "lossy-compression-theme";

/**
 * 讀出上次選的主題。
 * @returns {string|null} "dark"、"light"，沒選過時是 null
 */
function readSavedTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY);
  } catch (error) {
    return null; // 有些瀏覽器設定會禁止儲存
  }
}

/**
 * 記住選擇的主題。
 * @param {string} theme - "dark" 或 "light"
 */
function saveTheme(theme) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch (error) {
    // 存不了也沒關係，只是下次要重新選
  }
}

/**
 * 目前實際顯示的主題。沒有手動選擇時跟隨電腦的設定。
 * @returns {string} "dark" 或 "light"
 */
function currentTheme() {
  const chosen = document.documentElement.getAttribute("data-theme");
  if (chosen === "dark" || chosen === "light") {
    return chosen;
  }
  if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

/** 更新按鈕文字，寫的是「按下去會變成什麼」。 */
function updateThemeButton() {
  if (currentTheme() === "dark") {
    setText("theme-button", "切換淺色");
  } else {
    setText("theme-button", "切換深色");
  }
}

/**
 * 套用上次選的主題，並設定切換按鈕。
 * @param {function} onChange - 主題改變後呼叫的函式，讓上傳區的圖案重新上色
 */
function setupTheme(onChange) {
  const saved = readSavedTheme();
  if (saved === "dark" || saved === "light") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  updateThemeButton();
  byId("theme-button").addEventListener("click", function () {
    let next = "dark";
    if (currentTheme() === "dark") {
      next = "light";
    }
    document.documentElement.setAttribute("data-theme", next);
    saveTheme(next);
    updateThemeButton();
    onChange();
  });
}

/* ---------- 啟動 ---------- */

setupTheme(drawAllArt);
preventStrayDrops();
setupPhotoPage();
setupPhotoUnpack();
setupVideoPage();
setupVideoUnpack();
showViewFromAddress();
window.addEventListener("hashchange", showViewFromAddress);
window.addEventListener("resize", drawAllArt);
