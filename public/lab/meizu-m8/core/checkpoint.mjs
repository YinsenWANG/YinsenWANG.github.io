/* Origin-private, optional boot checkpoint, not a general emulator save format.
 * It is generated only at the verified stock desktop before input is enabled.
 * No snapshot import, network transfer or user application-data persistence. */
import { sha } from "./proof.mjs";

const SCHEMA = "m8-pristine-desktop-v1";
const DB = "m8-local-startup";
const STORE = "desktop";
const PAGE = 4096;
const engine =
  "72555726df2be41e4cef27ff3f916a997b0f5213ea2ec714794699189621b11f";
const core = "0228c6441d9419371f4416decab70e530ee8d4e4f9729da535a835e5fb17f4f2";

async function transaction(mode, op) {
  let db;
  try {
    db = await new Promise((yes, no) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => yes(req.result);
      req.onerror = () => no(req.error);
      req.onblocked = () => no(Error("Local startup storage blocked"));
    });
    return await new Promise((yes, no) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => yes(req.result);
      tx.onabort = tx.onerror = () =>
        no(tx.error || Error("Local startup storage failed"));
    });
  } finally {
    db?.close();
  }
}

export const loadCheckpoint = async () =>
  (await transaction("readonly", s => s.get("latest"))) || { generation: null };
export const clearCheckpoint = () =>
  transaction("readwrite", s =>
    s.put({ generation: crypto.randomUUID() }, "latest")
  );

function ramBaseline(raw) {
  const records = new Map();
  const d = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let p = 15; p + 12 <= raw.length; ) {
    const addr = d.getUint32(p, true);
    const size = d.getUint32(p + 4, true);
    if (!addr) break;
    p += 12;
    for (let i = 0; i < size; ) {
      const offset = addr - 0x80000000 + i;
      const page = Math.floor(offset / PAGE) * PAGE;
      const within = offset - page;
      const end = i + Math.min(size - i, PAGE - within);
      const list = records.get(page) || [];
      list.push([within, raw.subarray(p + i, p + end)]);
      records.set(page, list);
      i = end;
    }
    p += size;
  }
  return records;
}

async function encode(bytes, baseline) {
  const offsets = [];
  const scratch = new Uint8Array(PAGE);
  let offset = 0;
  const stream = new ReadableStream({
    pull(out) {
      while (offset < bytes.length) {
        const i = offset;
        offset += PAGE;
        const page = bytes.subarray(i, offset);
        const old =
          baseline instanceof Uint8Array
            ? baseline.subarray(i, offset)
            : (() => {
                scratch.fill(0);
                for (const [at, block] of baseline.get(i) ?? [])
                  scratch.set(block, at);
                return scratch;
              })();
        // Compare aligned words, with a byte tail for a non-page-aligned disk.
        const count = Math.floor(page.length / 4);
        const a = new Uint32Array(page.buffer, page.byteOffset, count);
        const b = new Uint32Array(old.buffer, old.byteOffset, count);
        let j = 0;
        for (; j < count && a[j] === b[j]; j++);
        let diff = j !== count;
        for (let k = count * 4; !diff && k < page.length; k++)
          diff = page[k] !== old[k];
        if (!diff) continue;
        offsets.push(i);
        out.enqueue(page);
        return;
      }
      out.close();
    },
  });
  const data = new Uint8Array(
    await new Response(
      stream.pipeThrough(new CompressionStream("deflate-raw"))
    ).arrayBuffer()
  );
  return { offsets, data, digest: await deltaDigest(offsets, data) };
}

async function deltaDigest(offsets, data) {
  return sha(
    new TextEncoder().encode(JSON.stringify([offsets, await sha(data)]))
  );
}

async function decode(delta, capacity) {
  if (
    !(delta?.data instanceof Uint8Array) ||
    delta.data.byteLength > capacity + 1000000 ||
    !Array.isArray(delta.offsets) ||
    delta.offsets.length > Math.ceil(capacity / PAGE) ||
    (await deltaDigest(delta.offsets, delta.data)) !== delta.digest
  )
    throw Error("Local checkpoint is damaged");
  let last = -1,
    length = 0;
  for (const i of delta.offsets) {
    if (!Number.isInteger(i) || i <= last || i >= capacity || i % PAGE)
      throw Error("Invalid checkpoint page");
    length += Math.min(PAGE, capacity - i);
    last = i;
  }
  const bytes = new Uint8Array(length);
  const reader = new Blob([delta.data])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > length)
        throw Error("Checkpoint data exceeds expected size");
      bytes.set(value, n);
      n += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (n !== length) throw Error("Truncated local checkpoint");
  return bytes;
}

function apply(offsets, bytes, dst) {
  let k = 0;
  for (const i of offsets) {
    const n = Math.min(PAGE, dst.length - i);
    dst.set(bytes.subarray(k, k + n), i);
    k += n;
  }
}

function cpu(b, input) {
  const m = b.m,
    n = m._m8_snap_size();
  if (input && input.length !== n) throw Error("Checkpoint CPU model mismatch");
  const p = m._malloc(n);
  if (!p) throw Error("Not enough memory for checkpoint");
  try {
    if (input) {
      m.HEAPU8.set(input, p);
      b.error(m._m8_snap_put(p, n), "Restore local CPU state");
    } else {
      b.error(m._m8_snap_get(p, n), "Capture local CPU state");
      return m.HEAPU8.slice(p, p + n);
    }
  } finally {
    m._free(p);
  }
}

export async function saveCheckpoint(
  b,
  raw,
  rom,
  diskBaseline,
  proof,
  generation,
  media = "none"
) {
  const state = cpu(b);
  const ram = await encode(b.ram(), ramBaseline(raw));
  const disk = await encode(b.localFlash, diskBaseline);
  const meta = {
    ticks: b.ticks,
    pc: b.pc,
    shell: b.shell,
    shellUIReady: b.shellUIReady,
    vicmask: b.vicmask,
    com: b.com,
    pending: [...b.pending],
    reg: [...b.reg],
    mm: [...b.mm],
    io: [...b.b.pages].map(([a, p]) => [a, [...new Uint8Array(p.buffer)]]),
    iic: [...b.iic].map(([p, d]) => [
      p,
      {
        con: d.con,
        addr: d.addr,
        data: d.data,
        adr: [...d.adr],
        regs: [...d.regs],
      },
    ]),
    modem: { buffer: b.modem.buffer, direct: b.modem.direct, irq: b.modem.irq },
    proof,
  };
  const cpuDigest = await sha(state);
  const integrity = await sha(new TextEncoder().encode(JSON.stringify(meta)));
  let saved = false;
  await transaction("readwrite", s => {
    const req = s.get("latest");
    req.onsuccess = () => {
      if ((req.result?.generation ?? null) !== generation) return;
      s.put(
        {
          generation,
          schema: SCHEMA,
          engine,
          core,
          rom,
          media,
          ram,
          disk,
          state,
          cpuDigest,
          meta,
          integrity,
        },
        "latest"
      );
      saved = true;
    };
    return req;
  });
  if (!saved) throw Error("Checkpoint was cleared in another tab");
  return ram.data.byteLength + disk.data.byteLength + state.byteLength;
}

export async function restoreCheckpoint(b, record, rom, media = "none") {
  if (
    record?.schema !== SCHEMA ||
    record.engine !== engine ||
    record.core !== core ||
    record.rom !== rom ||
    record.media !== media
  )
    throw Error("Checkpoint does not match this firmware and emulator version");
  const { meta, state, disk, ram } = record;
  if (
    !meta?.shellUIReady ||
    !Number.isInteger(meta?.ticks) ||
    meta.ticks < 1 ||
    meta.ticks > 76000 ||
    !(state instanceof Uint8Array) ||
    state.length !== b.m._m8_snap_size() ||
    (await sha(state)) !== record.cpuDigest ||
    (await sha(new TextEncoder().encode(JSON.stringify(meta)))) !==
      record.integrity
  )
    throw Error("Checkpoint state failed validation");
  const [ramBytes, diskBytes] = await Promise.all([
    decode(ram, b.ram().length),
    decode(disk, b.localFlash.length),
  ]);
  apply(ram.offsets, ramBytes, b.ram());
  apply(disk.offsets, diskBytes, b.localFlash);
  cpu(b, state);
  for (const key of ["ticks", "pc", "shell", "shellUIReady", "vicmask", "com"])
    b[key] = meta[key];
  b.reg = new Map(meta.reg);
  b.mm = new Map(meta.mm);
  b.pending = new Set(meta.pending);
  for (const [a, p] of meta.io) {
    if (p.length !== PAGE) throw Error("Invalid MMIO checkpoint");
    new Uint8Array(b.b.page(a, true).buffer).set(p);
  }
  for (const [a, d] of meta.iic)
    Object.assign(b.iic.get(a), d, {
      adr: new Map(d.adr),
      regs: new Map(d.regs),
    });
  Object.assign(b.modem, meta.modem);
}
