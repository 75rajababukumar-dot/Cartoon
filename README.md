# RAJA AI CARTOON STUDIO  (v2 – असली 3D engine के साथ)

## 1) APK (सिर्फ़ github.com से)
1. github.com पर नया repository बनाएँ, इस zip की सारी files upload करें (छुपा `.github` folder भी;
   न जाए तो "Create new file" में `.github/workflows/build-apk.yml` नाम से content paste करें)।
2. **Actions** tab → "Build RAJA AI CARTOON STUDIO APK" चलने दें (5–8 मिनट)।
3. Run के नीचे **Artifacts** से APK zip download करें।

## 2) Server (`server/`) — Docker host (Render paid / Railway / VPS), ffmpeg Dockerfile में है
Environment variables:
| नाम | ज़रूरी | मतलब |
|---|---|---|
| `RUNWAY_API_KEY` | हाँ | dev.runwayml.com से API key (असली 3D rendering: Aleph) |
| `GEMINI_API_KEY` | हाँ* | *या app Settings से सेव करें |
| `APP_TOKEN` | हाँ | कोई secret शब्द; वही app में डालें |
| `DATA_DIR` | हाँ | persistent disk path (जैसे `/data`) — बिना disk के restart पर काम खो जाएगा |
| `MAX_JOB_USD` | सुझाव | एक video का अधिकतम खर्च, जैसे `200` |
| `RUNWAY_MODEL` | नहीं | default `aleph2` (docs में पुराना नाम `gen4_aleph`) |
| `RUNWAY_USD_PER_SEC` | नहीं | अनुमान के लिए, default `0.28` |
| `SCENE_SECONDS` / `RENDER_PARALLEL` / `SCENE_RETRIES` | नहीं | 10 / 2 / 3 |

## 3) App में
Settings → Server URL + App Token → "सर्वर जाँचें" (engine और Gemini की स्थिति दिखेगी) → Gemini key सेव → टेस्ट।
वीडियो चुनने के बाद ऐप **खर्च का अनुमान** दिखाता है; पहले "पहला सीन टेस्ट करें" दबाएँ।

## 4) Server test (बिना paid API)
`cd server && node test/run-test.js` — नकली Runway/Gemini पर queue, retry, resume, join, audio जाँचता है।
(यह सिर्फ़ plumbing टेस्ट है, 3D quality का नहीं।)
