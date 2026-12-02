# 影片跟讀介面

當使用者要求影片旁的句子清單、逐句播放或跟讀練習時，優先使用此模式。保留歌曲的精選字卡、筆記、CSV 和聽音選詞；已有作品另建入口，保留既有歌曲和儲存識別。

## 內容先於播放器

只納入 SKILL.md 允許交付的文字。使用者貼上的全文可逐行整理。收到 YouTube 連結時，先查官方影片說明欄、字幕、歌詞來源，分開記錄取得歌詞與取得時間碼的結果；不要一開始就要求貼全文，也不要以能讀到全文作為可完整重製的依據。

每句依前後文決定當句詞義，分開提供自然繁中 `zh`、貼近原句的理解 `literal`、翻譯理由 `explanation`。省略的對象有語境依據才補，推測另標；語氣詞解釋作用，不固定對成「啊／喔」。詞彙保留當句義 `meaning`、文法／語氣作用 `role`、可選的完整口語形式 `baseForm`。固定搭配可作有意義詞塊；拆解須覆蓋原文，不按字母或空白亂切。

## 視覺與操作

- 桌面左側是 16:9 官方影片及目前一句，右側可捲動句子清單、全部／收藏與已練進度。使用者這次指定冷藍背景、白色面板、深藍字與藍色主要播放鍵；新任務的明確設計要求優先。
- 泰文可點，每個詞下方直接放該詞羅馬拼音；整句自然繁中在下。點詞展開當句詞義、作用和獨立女聲，完整翻譯理由可展開。
- 下方集中重聽、上一句、播放／暫停、下一句、全螢幕；提供速度 0.5／0.75／1／1.25、每句 1／2／3／5／無限次、跟讀停頓與播完後下一句／整課循環／停住。
- 泰文、拼音、中文、拆詞可切換。盲聽同時隱藏主要字幕及句子清單答案；重組句子用可點按詞塊，重複詞以不同位置 ID 區分，但相同詞互換不得誤判。揭示答案視為輔助練習。
- 收藏句子／單字、搜尋、已練進度、翻譯修正、字體／大小／顏色及進度備份獨立於其他歌曲。匯入須核對歌曲 ID、schema 和有效行 ID，非法資料不部分套用。localStorage 不可用仍能閱讀及匯出當次資料。
- iPhone 改上下排列，播放鍵易點，清單可折疊，不讓設定區把字幕擠出視窗。鍵盤快捷鍵不攔截表單輸入。全螢幕 API 不可用時改專注版面，始終有可見退出鍵。

## 語音與時間碼

女聲仍固定 Premwadee，每句及每詞嵌入自己的 MP3；由點按同步呼叫 play，後續循環遭瀏覽器攔截時停下並提示手動重播。播放、停頓、錄音、切句都有取消機制；快速切換不得殘留定時器、重疊播放或錯記已練。

官方 YouTube 影片可嵌入，只有影片需要網路。官方 IFrame API 是播放器整合的可選外部依賴，不是歌詞來源或 TTS 服務。播放女聲時暫停影片，影片被平台封鎖則提供原曲外部連結。

原唱逐句播放必須有同一版本有效的 `start`／`end` 和明確核對狀態；其他語言字幕僅可作定位參考，不能直接宣稱泰文或逐詞對齊。有時間碼才能啟用原唱句子循環與句首提早／句尾延長，無時間碼仍完整提供女聲跟讀。使用者可在編輯器手動填入並確認時間，標示本機修正，不升格為已查證官方資料。未知時間不顯示假的秒數。

## 錄音對比

僅使用者按啟用後請求麥克風。以 `MediaRecorder.isTypeSupported` 選支援的 MP4／WebM 等格式，不固定副檔名冒充格式。錄音僅在本機記憶體，以 object URL 供原生播放器重聽／下載，不傳伺服器、不做自動發音評分。停用、停止練習、離頁與錯誤時釋放 tracks／timer；重錄釋放舊 object URL。權限被拒或不支援時提供可理解的提示，其他功能可繼續。未實際錄音不能宣稱麥克風測試通過。

## 資料與產製

`assets/shadowing-template.html`、`shadowing.css`、`shadowing-core.js`、`shadowing-app.js` 是可重用來源。`scripts/build_shadowing.py` 將它們和已校對資料內嵌成單一 HTML，另產出 Markdown、兩欄 Anki CSV、文字版對照 JSON。音檔快取以 UTF-8 泰文 SHA256 命名；可選 `--synthesize` 使用已安裝的 edge-tts，仍失敗的音訊明示缺漏，不換女聲或假裝生成成功。

輸入 JSON 主要欄位：

```json
{
  "id": "artist-song-version",
  "title": "泰文歌名",
  "subtitle": "繁中標題",
  "artist": "歌手",
  "sourceUrl": "官方影片連結",
  "videoId": "YouTube 的 11 字元 ID",
  "sourceNote": "文字與版本來源",
  "timingNote": "實際核對範圍",
  "lines": [{
    "thai": "本次可交付的完整原文行",
    "roman": "按音節的教學羅馬拼音",
    "zh": "自然繁中",
    "literal": "貼近原句的理解",
    "explanation": "此處如何選義、處理省略與語氣",
    "note": "疑義或歌詞語說明",
    "section": "實際段落",
    "start": null,
    "end": null,
    "timingVerified": false,
    "words": [{"thai": "詞塊", "romanization": "詞塊拼音", "meaning": "當句意思", "role": "句中作用"}]
  }],
  "cards": [{"thai": "精選詞塊", "romanization": "拼音", "meaning": "繁中意思", "tones": ["中"], "usage": "日常用法"}]
}
```

產製範例（路徑按當前工作區調整）：

```text
python scripts/build_shadowing.py --input reviewed-lesson.json --output outputs/song --audio-cache work/voice-cache --synthesize
```

## 驗證

先驗證播放順序、重複次數、停頓取消、最後一句、播放錯誤與時間碼門檻。再以實際頁面測正常／慢速、單詞切回整句、快速切句、收藏、盲聽、重組、聽音選詞與匯出匯入。以手機寬度確認無水平溢出。錄音和 iPhone 實機未測時說明範圍，不能以桌面 API 存在代替實測。公開部署僅在使用者授權後進行，完成要核對 Pages 建置狀態與實際公開頁面。

技術參考：[YouTube IFrame API](https://developers.google.com/youtube/iframe_api_reference)、[MediaRecorder](https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder)。
