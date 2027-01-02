// Programs the browser builds while frames go on (KHR_parallel_shader_compile), as DrawnUI for Rust's render.rs (Link, soon).

export interface Link { Program: WebGLProgram; Vs: WebGLShader; Fs: WebGLShader }

/** Per WebGL context: programs asked for and not taken yet, by their texts. */
export class Linker {
  private readonly asked = new Map<string, Link>();
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.parallel = gl.getExtension("KHR_parallel_shader_compile");
  }

  /** Asks for the program; true = Take will not wait for it (or the browser cannot say). */
  Soon(vs: string, fs: string): boolean {
    if (!this.parallel) return true;
    let link = this.asked.get(fs + vs);
    if (!link) this.asked.set(fs + vs, link = this.Start(vs, fs));
    return this.gl.getProgramParameter(link.Program, this.parallel.COMPLETION_STATUS_KHR) === true;
  }

  /** The program, linked (its status not read); the caller's from now on. */
  Take(vs: string, fs: string): Link {
    const link = this.asked.get(fs + vs) ?? this.Start(vs, fs);
    this.asked.delete(fs + vs);
    return link;
  }

  private Start(vs: string, fs: string): Link {
    const gl = this.gl, Program = gl.createProgram()!;
    const add = (type: number, text: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(Program, s); return s; };
    const Vs = add(gl.VERTEX_SHADER, vs), Fs = add(gl.FRAGMENT_SHADER, fs);
    gl.linkProgram(Program);
    return { Program, Vs, Fs };
  }
}
