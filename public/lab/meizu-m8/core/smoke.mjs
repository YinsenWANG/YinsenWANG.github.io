/* eslint-disable no-console -- Emulator diagnostic sink for standalone execution. */
/* These are tiny authored ARM programs, independent of any M8 firmware. */
const base = 0x50000000;
function check(c, msg) {
  if (!c) throw new Error(msg);
}
export function smoke(m, log = console.log) {
  const board = {
    io(w, a, s, v) {
      if (w) board.mm = v;
      return board.mm || 0;
    },
    code() {},
    badmem(...x) {
      log("BADMEM", ...x);
    },
  };
  m.board = board;
  check(m._m8_init(2 << 20, 0) === 0, "initialize ARM1176");
  const ram = m._m8_ram() >>> 0,
    d = new DataView(m.HEAPU8.buffer, ram, 2 << 20);
  const words = (off, ins) =>
    ins.forEach((x, i) => d.setUint32(off + i * 4, x, true));
  const pc = 0x8000;
  words(pc, [0xe3a00028, 0xe2800002, 0xe1a00000]); // mov r0,#40; add r0,#2; nop
  check(
    m._m8_run(base + pc, base + pc + 8, 0) === 0 && m._m8_rd(0) === 42,
    "ARM32 calculation"
  );
  log("PASS ARM1176 Wasm: MOV + ADD = 42");

  check(m._m8_map_mmio(0x70000000, 0x1000) === 0, "map fixture MMIO");
  words(pc, [0xe59f1008, 0xe3a0002b, 0xe5810000, 0xe5912000, 0x70000040]);
  check(
    m._m8_run(base + pc, base + pc + 16, 0) === 0 &&
      m._m8_rd(2) === 43 &&
      board.mm === 43,
    "guest LDR/STR → Wasm memory mapped I/O"
  );
  log("PASS ARM physical MMIO: STR 43 → device → LDR 43");

  words(0x4000 + 0x500 * 4, [0x50000c02]); // identity 1 MiB section
  words(0x4000 + 0x800 * 4, [0x50000c02]); // relocated executable section
  words(0x4000 + 0xfff * 4, [0x50000c02]); // high vector page within section
  check(m._m8_cpwr(2, 0, 0, 0, base + 0x4000) === 0, "TTBR0");
  check(m._m8_cpwr(3, 0, 0, 0, 0xffffffff) === 0, "DACR");
  check(
    m._m8_cpwr(1, 0, 0, 0, (m._m8_cp(1, 0, 0, 0) | 0x2001) >>> 0) === 0,
    "SCTLR M/V"
  );
  words(pc, [0xe3a0003f, 0xe1a00000]);
  check(
    m._m8_run(0x80008000, 0x80008004, 0) === 0 && m._m8_rd(0) === 63,
    "MMU translated ARM VA 80008000 → PA 50008000"
  );
  log("PASS ARM MMU: section translation and execution through new address");

  words(pc + 0x40, [0xef000000, 0xe1a00000]); // SVC #0
  words(0xf0008, [0xe3a0a011]); // SVC vector at ffff0008
  check(m._m8_wr(16, 0x10) === 0, "enter ARM USR mode");
  check(
    m._m8_run(0x80008040, 0xffff000c, 200) === 0 &&
      m._m8_rd(10) === 17 &&
      (m._m8_rd(16) & 31) === 0x13,
    "SVC vector and banked CPSR mode"
  );
  log("PASS ARM exception: user SVC → high vector → SVC mode");

  words(pc + 0x80, [0xe3a03209, 0xe5930000, 0xe1a00000]); // mov r3,#90000000; ldr r0,[r3]
  words(0xf0010, [0xe3a0a015]); // data-abort vector
  check(m._m8_wr(16, 0x10) === 0, "return to ARM USR mode");
  check(
    m._m8_run(0x80008080, 0xffff0014, 200) === 0 &&
      m._m8_rd(10) === 21 &&
      (m._m8_rd(16) & 31) === 0x17,
    "DABT vector and banked CPSR mode"
  );
  log(
    "PASS ARM exception: unmapped guest virtual page → data abort → high vector → ABT mode"
  );
}
