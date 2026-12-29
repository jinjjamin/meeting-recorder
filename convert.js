// webm(opus) 녹음을 m4a(aac)로 바꿔요. 아이폰의 파일 앱이나 카카오톡은 webm을 잘 못 열어서 필요해요.
// 휴대폰 안에서만 처리하고(WebCodecs), 저장된 원본 녹음은 건드리지 않아요.

export const canConvert = () => "AudioDecoder" in window && "AudioEncoder" in window;

const FRAME = 1024;     // AAC 한 조각의 샘플 수
const PER_CHUNK = 50;   // m4a 안에서 한 묶음에 넣는 조각 수
const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

// ------------------------------------------------------------ webm 읽기
// 안에 다른 항목을 담는 상자들은 크기를 무시하고 그냥 들어가요 (녹음 중에 만든 webm은 크기가 안 적혀 있을 수 있어요)
const MASTERS = new Set([0x18538067, 0x1f43b675, 0xa0, 0x1654ae6b, 0xae, 0xe1]);

function* readWebm(u8) {
  let p = 0;
  const vint = (keepMarker) => {
    const first = u8[p];
    const len = Math.clz32(first) - 23;
    if (len > 8 || p + len > u8.length) return null;
    let v = keepMarker ? first : first & (0xff >> len);
    for (let i = 1; i < len; i++) v = v * 256 + u8[p + i];
    p += len;
    return v;
  };
  while (p < u8.length) {
    const id = vint(true);
    const size = id === null ? null : vint(false);
    if (size === null) return; // 끝이 잘린 파일은 읽은 데까지만
    if (MASTERS.has(id)) continue;
    if (p + size > u8.length) return;
    yield { id, data: u8.subarray(p, p + size), end: p + size };
    p += size;
  }
}

// ------------------------------------------------------------ m4a 쓰기
const u32 = (...v) => { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x)); return b; };
const u16 = (...v) => { const b = new Uint8Array(v.length * 2), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint16(i * 2, x)); return b; };
const str = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function box(type, ...parts) {
  const size = parts.reduce((n, b) => n + b.length, 8);
  const out = new Uint8Array(size);
  out.set(u32(size)); out.set(str(type), 4);
  let p = 8;
  for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}

function buildM4a(chunks, sizes, rate, channels, bitrate) {
  const ftyp = box("ftyp", str("M4A "), u32(0), str("M4A mp42isom"));
  const mdatSize = chunks.reduce((n, c) => n + c.length, 8);
  const offsets = [];
  let at = ftyp.length + 8;
  for (const c of chunks) { offsets.push(at); at += c.length; }

  const n = sizes.length, duration = n * FRAME;
  const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
  const asc = u16((2 << 11) | (RATES.indexOf(rate) << 7) | (channels << 3)); // AAC-LC
  const esds = box("esds", u32(0),
    Uint8Array.of(3, 25, 0, 1, 0, 4, 17, 0x40, 0x15, 0, 0, 0), u32(bitrate, bitrate),
    Uint8Array.of(5, 2), asc, Uint8Array.of(6, 1, 2));
  const mp4a = box("mp4a", u32(0), u16(0, 1), u32(0, 0), u16(channels, 16, 0, 0), u32(rate * 65536), esds);
  const full = Math.floor(n / PER_CHUNK), rest = n % PER_CHUNK;
  const stsc = [];
  if (full) stsc.push(1, PER_CHUNK, 1);
  if (rest) stsc.push(full + 1, rest, 1);
  const stbl = box("stbl",
    box("stsd", u32(0, 1), mp4a),
    box("stts", u32(0, 1, n, FRAME)),
    box("stsc", u32(0, stsc.length / 3, ...stsc)),
    box("stsz", u32(0, 0, n), Uint8Array.from(sizes.flatMap((s) => [s >>> 24, s >>> 16, s >>> 8, s]))),
    box("stco", u32(0, offsets.length), Uint8Array.from(offsets.flatMap((s) => [s >>> 24, s >>> 16, s >>> 8, s]))));
  const moov = box("moov",
    box("mvhd", u32(0, 0, 0, rate, duration, 0x10000), u16(0x100, 0), u32(0, 0), matrix, u32(0, 0, 0, 0, 0, 0, 2)),
    box("trak",
      box("tkhd", u32(7, 0, 0, 1, 0, duration, 0, 0), u16(0, 0, 0x100, 0), matrix, u32(0, 0)),
      box("mdia",
        box("mdhd", u32(0, 0, 0, rate, duration), u16(0x55c4, 0)),
        box("hdlr", u32(0, 0), str("soun"), u32(0, 0, 0), str("sound\0")),
        box("minf",
          box("smhd", u32(0, 0)),
          box("dinf", box("dref", u32(0, 1), box("url ", u32(1)))),
          stbl))));
  return new Blob([ftyp, u32(mdatSize), str("mdat"), ...chunks, moov], { type: "audio/mp4" });
}

// ------------------------------------------------------------ 바꾸기
const aacConfig = (sampleRate, numberOfChannels, bitrate) =>
  ({ codec: "mp4a.40.2", sampleRate, numberOfChannels, bitrate, aac: { format: "aac" } });
// 기기마다 되는 음질이 달라서, 작은 것부터 되는 걸 찾아요
async function pickBitrate(rate, channels) {
  for (const b of [64000, 96000, 128000]) {
    if ((await AudioEncoder.isConfigSupported(aacConfig(rate, channels, b)).catch(() => null))?.supported) return b;
  }
  return 128000;
}

// onProgress(0~1), cancelled()가 true면 중간에 그만둬요 (null을 돌려줌)
export async function webmToM4a(blob, { onProgress, cancelled } = {}) {
  const u8 = new Uint8Array(await blob.arrayBuffer());
  let failed = null, encoder = null, rate = 0, channels = 0, bitrate = 0;
  const chunks = [], sizes = [];
  let group = [];
  const flushGroup = () => {
    if (!group.length) return;
    const all = new Uint8Array(group.reduce((n, g) => n + g.length, 0));
    let p = 0;
    for (const g of group) { all.set(g, p); p += g.length; }
    chunks.push(all);
    group = [];
  };

  const startEncoder = (first) => {
    rate = first.sampleRate; channels = first.numberOfChannels;
    if (!RATES.includes(rate)) throw new Error("지원하지 않는 샘플레이트 " + rate);
    encoder = new AudioEncoder({
      output: (c) => {
        const b = new Uint8Array(c.byteLength);
        c.copyTo(b);
        group.push(b); sizes.push(b.length);
        if (group.length === PER_CHUNK) flushGroup();
      },
      error: (e) => { failed ||= e; },
    });
    encoder.configure(aacConfig(rate, channels, bitrate));
  };
  const decoder = new AudioDecoder({
    output: (data) => {
      try {
        if (failed) return;
        if (!encoder) startEncoder(data);
        encoder.encode(data);
      } catch (e) { failed ||= e; } finally { data.close(); }
    },
    error: (e) => { failed ||= e; },
  });
  const close = () => { for (const c of [decoder, encoder]) try { if (c && c.state !== "closed") c.close(); } catch {} };

  try {
    let codec = "", priv = null, srcRate = 48000, srcCh = 1, cluster = 0, count = 0;
    for (const { id, data, end } of readWebm(u8)) {
      if (id === 0x86) codec = String.fromCharCode(...data).replace(/\0+$/, "");
      else if (id === 0x63a2) priv = data.slice();
      else if (id === 0x9f) srcCh = data[data.length - 1];
      else if (id === 0xb5) { const d = new DataView(data.buffer, data.byteOffset, data.length); srcRate = data.length === 8 ? d.getFloat64(0) : d.getFloat32(0); }
      else if (id === 0xe7) cluster = data.reduce((v, b) => v * 256 + b, 0);
      else if (id === 0xa3 || id === 0xa1) {
        if (decoder.state === "unconfigured") {
          if (codec !== "A_OPUS") throw new Error("지원하지 않는 소리 형식 " + (codec || "?"));
          bitrate = await pickBitrate(48000, srcCh); // opus는 풀면 항상 48000Hz예요
          decoder.configure({ codec: "opus", sampleRate: srcRate, numberOfChannels: srcCh, ...(priv && { description: priv }) });
        }
        if (data[3] & 0x06) throw new Error("묶음(lacing) webm은 못 바꿔요");
        const rel = (data[1] << 24 >> 16) | data[2];
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp: (cluster + rel) * 1000, data: data.subarray(4) }));
        // 메모리가 넘치지 않게, 밀린 일이 끝나길 기다리면서 조금씩 넣어요
        if (++count % 100 === 0) {
          do { await new Promise((ok) => setTimeout(ok)); }
          while (!failed && !cancelled?.() && (decoder.decodeQueueSize > 100 || encoder?.encodeQueueSize > 100));
          if (failed) throw failed;
          if (cancelled?.()) return null;
          onProgress?.(end / u8.length);
        }
      }
    }
    if (!count) throw new Error("녹음에서 소리를 찾지 못했어요");
    await decoder.flush();
    if (failed) throw failed;
    await encoder.flush();
    if (failed) throw failed;
    flushGroup();
    if (!sizes.length) throw new Error("바꾼 소리가 비어 있어요");
    if (cancelled?.()) return null;
    return { blob: buildM4a(chunks, sizes, rate, channels, bitrate), duration: sizes.length * FRAME / rate };
  } finally {
    close();
  }
}
