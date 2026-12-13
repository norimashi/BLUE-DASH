// binjgb uses CPU cycles at the original GB rate, including on double-speed CGB.
const CLOCK = 4194304;
const FRAME = 1, AUDIO = 2, DONE = 4;
export const SAMPLES = 512;
export const BUTTONS = ['up', 'down', 'left', 'right', 'A', 'B', 'start', 'select'];

export function validSave(bytes) {
  if (bytes?.length !== 8192 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'TLB2') return false;
  const songs = bytes[4];
  if (!songs || songs > 9) return false;
  // Four characters, eight charts each, a 32-bit best score and one rank.
  const end = 5 + songs * 4 * 8 * 5;
  let sum = 0x5a;
  for (let i = 5; i < end; i++) sum = ((sum << 1 & 255) | (sum >> 7)) ^ bytes[i];
  return sum === bytes[end];
}

export class Machine {
  constructor(mod, rom, rate, save) {
    this.mod = mod;
    if (String.fromCharCode(...rom.subarray(0x134, 0x13c)) !== 'BLUEDASH' ||
        rom.length !== (32768 << rom[0x148])) throw new Error('Invalid BlueDash.gbc');
    this.rom = mod._malloc(rom.length);
    mod.HEAPU8.set(rom, this.rom);
    const gb = this.gb = mod._emulator_new_simple(this.rom, rom.length, rate, SAMPLES, 0);
    if (!gb) throw new Error('Cannot start GBC');
    this.pad = mod._joypad_new();
    mod._emulator_set_default_joypad_callback(gb, this.pad);
    this.pixels = new Uint8ClampedArray(mod.HEAP8.buffer, mod._get_frame_buffer_ptr(gb), 160 * 144 * 4);
    this.audio = new Uint8Array(mod.HEAP8.buffer, mod._get_audio_buffer_ptr(gb), SAMPLES * 2);
    this.file = mod._ext_ram_file_data_new(gb);
    this.ram = new Uint8Array(mod.HEAP8.buffer, mod._get_file_data_ptr(this.file), mod._get_file_data_size(this.file));
    if (save) {
      if (!validSave(save) || this.ram.length !== save.length) throw new Error('Invalid save');
      this.ram.set(save);
      mod._emulator_read_ext_ram(gb, this.file);
    }
    this.target = mod._emulator_get_ticks_f64(gb);
    for (const button of BUTTONS) this.press(button, false);
  }

  press(button, down) {
    this.mod['_set_joyp_' + button](this.gb, down ? 1 : 0);
  }

  // Advance to an absolute clock target so fractional cycles never accumulate drift.
  advance(seconds, onAudio) {
    const {mod, gb} = this;
    this.target += seconds * CLOCK;
    let changed = false;
    for (;;) {
      const flags = mod._emulator_run_until_f64(gb, Math.floor(this.target));
      if (!(flags & (FRAME | AUDIO | DONE))) throw new Error('Emulator stopped (' + flags + ')');
      if (flags & FRAME) changed = true;
      if (flags & AUDIO) onAudio(this.audio);
      if (flags & DONE) return changed;
    }
  }

  readSave() {
    this.mod._emulator_write_ext_ram(this.gb, this.file);
    return this.ram.slice();
  }

  saveChanged() {
    return !!this.mod._emulator_was_ext_ram_updated(this.gb);
  }

  close() {
    this.mod._file_data_delete(this.file);
    this.mod._free(this.file);
    this.mod._joypad_delete(this.pad);
    this.mod._emulator_delete(this.gb);
    this.mod._free(this.rom);
  }
}
