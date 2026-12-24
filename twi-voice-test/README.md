# Twi voice test

Step 1 of the Twi speaking app: compare Khaya and Gemini Live on hearing and speaking Asante Twi.

## Run it

Needs Node 22.9 or newer.

1. `npm install`
2. Copy `.env.example` to `.env` and add your keys: Khaya from https://docs.khaya.ai, Gemini from https://aistudio.google.com
3. `npm start`, then open http://localhost:3000

### On your phone

Phones only allow the microphone on https, so use a tunnel:

1. Set `APP_PASSCODE` in `.env` to something long, then `npm start`. It stops strangers spending your credits.
2. `cloudflared tunnel --url http://localhost:3000`
3. Open the https address it prints with `/?code=YOUR_PASSCODE` on the end.

## What the times mean

- **Hearing:** from when you stop recording to the final transcript, measured on the server. Gemini Live gets
  audio while you talk. Khaya only takes finished recordings, so it starts when you stop.
- **Speaking:** time to the first sound, and to the full clip.

## Choices worth knowing

- Khaya uses `volta-tts`, its newer opt-in voice model, and its only recogniser, `birim-asr`.
- Gemini uses `gemini-live-1`, which lists Akan. The transcription-only Live model doesn't.
- Gemini Live is a conversational model told to read aloud, so it can drift from the text. Its own transcript is
  shown next to the audio to catch that.
- Recordings aren't stored. They go to both services, and Google may use free-tier audio to improve its products.
- Khaya's free plan allows 10 requests a minute.

`npm test` runs against mocks and uses no credits.
