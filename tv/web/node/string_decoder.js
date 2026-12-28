/** Bytes to text, for characters that are cut in half between two pieces. */
export class StringDecoder {
  #d = new TextDecoder('utf-8', { ignoreBOM: true });

  write(chunk) {
    return this.#d.decode(chunk, { stream: true });
  }

  end() {
    return this.#d.decode();
  }
}
