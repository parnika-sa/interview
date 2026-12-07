# 🎙️ AI Interview Copilot — Complete Setup & User Guide

Yeh guide aapke friend ko step-by-step batayegi ki is **Real-Time AI Interview Copilot** ko apne laptop par kaise setup karna hai aur live interviews (Google Meet, Zoom, MS Teams) mein kaise use karna hai.

---

## 🌟 Yeh Tool Kya Karta Hai?
Jab aap online technical interview de rahe hote hain, yeh tool:
1. Interviewer ki aawaaz ko live sun kar **text (captions)** mein convert karta hai (Deepgram).
2. Bina koi button dabaye automatically **1–1.5 second mein eye-level par spoken answers** stream karta hai (Groq / Claude).
3. Aapke **uploaded Resume/PDF** se project aur experience related sawaalon ka jawab deta hai (Pinecone RAG).
4. **Desktop Ghost App** mode mein **Screen Share par 100% Invisible** rehta hai (aapko screen par dikhega, interviewer ko nahi dikhega!).

---

## 🚀 Start Karne Ke 2 Tarike Hain

### Tarika 1: Sirf Shared Live Link Use Karna (Sabse Fast — 2 Min)
*Agar aapke dost ne aapko apna live Vercel URL aur PIN de diya hai aur khud setup nahi karna:*
1. **Browser mein:** Chrome/Edge mein Live URL kholein ➔ Master PIN daalein ➔ Direct use karein.
2. **Ghost Desktop App (Recommended for Zoom/Teams/Screen Share):**
   - Repo download/extract karein aur folder mein terminal khol kar run karein:
     ```bash
     npm run desktop:install
     npm run desktop
     ```
   - App khulne par apna **Live Vercel URL** paste karein ➔ **Connect to Live App** par click karein ➔ Master PIN daalein!

---

### Tarika 2: Apne Laptop Par Apni Free API Keys Ke Sath Full Setup (15 Min)
*Isse aapke apne 100% free credits use honge aur local server par zero latency milegi.*

#### 📋 Requirements:
- **Node.js (v18 ya latest):** [nodejs.org](https://nodejs.org) se LTS download karke install karein.
- **Google Chrome** ya **Microsoft Edge**.
- **Wired Headphones / Earphones** (Bluetooth se better, zero lag aur zero echo ke liye).

---

#### Step 1: Project Download & Dependencies Install Karein
Project folder ke andar terminal (PowerShell / Command Prompt) open karein aur run karein:

```bash
# 1. Main Web App packages install karein
npm install --legacy-peer-deps

# 2. Invisible Desktop App (Electron) install karein
npm run desktop:install
```

---

#### Step 2: Free API Keys Generate Karein (Sab Free Tiers Hain!)

| Service | Kyun Chahiye | Free Account Link |
| :--- | :--- | :--- |
| **1. Groq** | Ultra-fast AI answers (~0.5 sec) — **Free** | [console.groq.com](https://console.groq.com) |
| **2. Deepgram** | Live Speech-to-Text (**\$200 Free Credit**) | [console.deepgram.com](https://console.deepgram.com) |
| **3. Google Gemini** | Resume PDF embeddings — **Free** | [aistudio.google.com](https://aistudio.google.com) |
| **4. Pinecone** | Resume / PDF Vector Storage — **Free** | [app.pinecone.io](https://app.pinecone.io) |
| **5. Tavily** | Live Web Search (1000/month free) | [app.tavily.com](https://app.tavily.com) |
| **6. Anthropic** *(Optional)* | Claude Sonnet answers (agar credits hon) | [console.anthropic.com](https://console.anthropic.com) |

---

#### Step 3: `.env.local` File Banayein
Project ke root folder mein `.env.local` naam ki file banayein aur apni keys paste karein:

```env
# Master PIN lock (Apni pasand ka PIN rakhein)
APP_PIN="1234"

# Audio Transcription - Deepgram
DEEPGRAM_API_KEY="your-deepgram-api-key"

# AI Models
MODEL="gemini-3.5-flash-lite"
GROQ_MODEL="qwen/qwen3.8-27b"
CLAUDE_MODEL="claude-sonnet-5-5"
GEMINI_API_KEY="your-gemini-api-key"
GROQ_API_KEY="your-groq-api-key"
ANTHROPIC_API_KEY=""

# Vector DB - Pinecone
PINECONE_API_KEY="your-pinecone-api-key"
PINECONE_ENVIRONMENT="us-east-1"
PINECONE_INDEX_NAME="interview-docs"

# Web Search - Tavily
TAVILY_API_KEY="your-tavily-api-key"
```

---

#### Step 4: Pinecone Database Index Banayein (Sirf 1 Baar)
Terminal mein run karein:

```bash
node scripts/setup-pinecone-index.js
node scripts/verify-setup.js
```
Jab `Setup verification complete!` dikhe, toh aap bilkul ready hain!

---

#### Step 5: App Run Karein

**Terminal 1 — Backend & Web Server Start Karein:**
```bash
npm run dev
```
*(Web browser mein `http://localhost:3000` par chalega — yahan zero cloud lag milta hai!)*

**Terminal 2 — Stealth Invisible Desktop App Launch Karein (Recommended):**
```bash
npm run desktop
```
Launcher aane par **`Or Open Local Server (http://localhost:3000)`** button click karein!

---

## 🎯 Live Interview Mein Use Kaise Karein?

### 1. Interview Se 5 Minute Pehle (Pre-Flight Check)
1. **PIN Unlock:** Apna `APP_PIN` (default `1234`) daal kar unlock karein.
2. **Interview Mode Select Karein:**
   - Top bar ke neeche apna interview type chunein: **`🛂 IELTS / Visa`** (IELTS Speaking & Immigration interviews), **`💻 Tech / Dev`** (Software/Coding), ya **`✏️ Custom`**.
3. **Profile & PDF Upload (Optional):**
   - Left panel mein **`📄 PDFs`** tab kholein:
     - **Candidate Profile Box** mein apni basic details (Name, Country, University/Course, Sponsor) likh sakte hain — yeh **0ms** mein har answer mein use hoga!
     - Apna **SOP / Resume / Profile PDF** upload karein. Jab PDF se answers nahi chahiye hon, toh **`Use PDFs` toggle OFF** kar dein ya **`Delete` / `Delete All`** button se PDF permanently delete kar dein.
4. **Model Select Karein:**
   - Top bar mein **`⚡ Groq`** select karein sabse fast (~0.5s) reply ke liye.
   - **`Auto` toggle ON** rakhein taaki question sunte hi apne aap answer generate ho jaye.
4. **Headphones Lagayein:** Echo rokne ke liye wired earphones pehan lein.

---

### 2. Audio Connect Karein (Google Meet / Zoom / MS Teams)

#### Case A: Agar Aap **Desktop Ghost App (`npm run desktop`)** Use Kar Rahe Hain:
1. Left panel mein **`🎙️ Audio`** tab kholein.
2. **`Connect Call Audio (Meet / Zoom / Teams)`** button click karein.
3. **Koi popup nahi aayega!** 1 click mein automatically aapke Zoom App, MS Teams App, Google Meet aur headphones ki system aawaaz capture hone lagegi!
4. Audio Signal Meter (green bar) par check karein ki samne wale ke bolne par bar move ho raha hai.

#### Case B: Agar Aap **Normal Chrome Browser (`localhost:3000` ya Vercel URL)** Use Kar Rahe Hain:
- **Google Meet / Zoom Web / Teams Web (Tab mein):**
  1. **`Connect Call Audio`** click karein.
  2. Popup mein **`Chrome Tab`** ➔ apna Meeting tab select karein ➔ neeche **"Also share tab audio"** ko **TICK** karein ➔ **Share**.
- **Zoom Desktop App / MS Teams Desktop App:**
  1. **`Connect Call Audio`** click karein.
  2. Popup mein **`Entire Screen`** select karein ➔ **"Also share system audio"** ko **TICK** karein ➔ **Share**. *(Windows browser par single app window se audio capture nahi hoti, sirf Entire Screen ya Chrome Tab se hoti hai).*

---

### 3. Answer Padhne Ka Sahi Tarika (Natural Eye-Contact)
- Desktop app ko drag karke **ekdum webcam ke neeche** rakh dein.
- Right side mein har answer eye-level par crisp spoken format mein aayega:
  - **IELTS / Visa Mode:** 🗣️ Opening Line ➔ 📌 Key Points ➔ ✨ Band 8+ Wrap-up (zero coding jargon).
  - **Tech Mode:** 🎯 Quick Answer ➔ 📌 Key Points ➔ 💻 Quick Example ➔ 💡 Senior Pro-Tip.
- **Line-by-line robot ki tarah mat padhein** — bullet points par nazar daal kar natural conversational tone mein bolein!

---

## ⌨️ Useful Shortcuts & Safety Rules

### Desktop Ghost App Shortcuts:
- **`Ctrl + Shift + H`**: Window ko turant **Hide / Show** karein (kisi bhi app mein hote huye kaam karta hai).
- **`Ctrl + Shift + G`**: Ghost / Invisible mode toggle karein.
- **`Ctrl + Enter`**: Manual/active question ko turant AI se answer karwayein.
- **`Ctrl + Shift + C`**: Web UI stealth mini-button toggle.

### ⚠️ Zaroori Safety Rules:
1. **Browser Mode mein kabhi "Entire Screen" share na karein!** Agar normal Chrome mein Copilot khula hai aur interviewer screen share mange, toh sirf **VS Code Window** ya **Coding Browser Tab** share karein.
2. **Ghost Mode Verify Karein:** Real interview se pehle ek baar apne phone se Zoom/Meet join karke laptop se screen share test kar lein — Desktop App mein `👻 Invisible ON` hone par phone screen par Copilot bilkul nahi dikhna chahiye.
3. **Offline / Manual Test:** Interview se pehle left side ke input box (`Type question offline...`) mein koi question type karke `Ask ↵` dabakar verify kar lein ki API keys sahi chal rahi hain.
