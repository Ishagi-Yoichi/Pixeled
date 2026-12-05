import { clamp, type Grade, type Look, type Recipe } from './recipe';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type Picture = { width: number; height: number; paint: (ctx: Context, x: number, y: number, w: number, h: number) => void };

const LUT_SIZE = 17;
const looks = new Map<Look, Uint8Array>();
function filmLut(look: Look) {
  let lut = looks.get(look);
  if (lut) return lut;
  lut = new Uint8Array(LUT_SIZE ** 3 * 3);
  for (let i = 0; i < LUT_SIZE ** 3; i++) {
    const r = (i % LUT_SIZE) / 16;
    const g = (Math.floor(i / LUT_SIZE) % LUT_SIZE) / 16;
    const b = Math.floor(i / LUT_SIZE ** 2) / 16;
    const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
    const out = look === 'mono' ? [luma, luma, luma] : look === 'warm'
      ? [r * 1.07 + 0.035, g * 0.98 + 0.02, b * 0.87 + 0.038]
      : look === 'cinema'
        ? [r * 0.91 + 0.14 * luma ** 2, g * 0.91 + 0.07 * (1 - luma), b * 0.83 + 0.12 * (1 - luma)]
        : [r, g, b];
    lut.set(out.map((v) => Math.round(clamp(v, 0, 1) * 255)), i * 3);
  }
  looks.set(look, lut);
  return lut;
}

function context(canvas: Surface): Context {
  const ctx = canvas.getContext('2d', { alpha: false }) as Context | null;
  if (!ctx) throw new Error('Canvas 2D is unavailable on this device.');
  return ctx;
}

function makeSurface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  return Object.assign(document.createElement('canvas'), { width, height });
}

const vertex = '#version 300 es\nout vec2 uv; void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));uv=vec2(p.x,1.0-p.y);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}';
const fragment = [
  '#version 300 es',
  'precision highp float; precision highp sampler3D;',
  'uniform sampler2D frame; uniform sampler3D lut; uniform vec4 grade; in vec2 uv; out vec4 outColor;',
  'void main(){ vec3 c=(texture(frame,uv).rgb - .5)*(1.0+grade.y)+.5+grade.x;',
  'float y=dot(c,vec3(.2126,.7152,.0722)); c=clamp(mix(vec3(y),c,1.0+grade.z),0.0,1.0);',
  'outColor=vec4(mix(c,texture(lut,(c*16.0+0.5)/17.0).rgb,grade.w),1.0); }',
].join('\n');

function createGrader(canvas: Surface) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const program = gl.createProgram();
  const frame = gl.createTexture();
  const lut = gl.createTexture();
  const shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const;
  for (const [kind, source] of shaders) {
    const shader = gl.createShader(kind);
    if (!shader) break;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  const dispose = () => {
    gl.deleteTexture(frame);
    gl.deleteTexture(lut);
    gl.deleteProgram(program);
  };
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { dispose(); return null; }
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, 'frame'), 0);
  gl.uniform1i(gl.getUniformLocation(program, 'lut'), 1);
  const gradeLocation = gl.getUniformLocation(program, 'grade');
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, frame);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, lut);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  let look: Look | undefined;
  let width = 0;
  let height = 0;
  return {
    draw(source: Surface, grade: Grade) {
      if (gl.isContextLost()) return false;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      if (width === source.width && height === source.height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else {
        width = source.width;
        height = source.height;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      if (look !== grade.look) {
        look = grade.look;
        gl.activeTexture(gl.TEXTURE1);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGB, gl.UNSIGNED_BYTE, filmLut(look));
      }
      gl.uniform4f(gradeLocation, grade.brightness, grade.contrast, grade.saturation, grade.look === 'none' ? 0 : grade.intensity);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
    dispose,
  };
}

function gradePixels(ctx: Context, width: number, height: number, grade: Grade) {
  const image = ctx.getImageData(0, 0, width, height);
  const { data } = image;
  const lut = filmLut(grade.look);
  const mix = grade.look === 'none' ? 0 : grade.intensity;
  const contrast = 1 + grade.contrast;
  for (let i = 0; i < data.length; i += 4) {
    const luma = (data[i] * .2126 + data[i + 1] * .7152 + data[i + 2] * .0722) / 255;
    const lift = (.5 - .5 * contrast) + grade.brightness - luma * contrast * grade.saturation;
    const scale = contrast * (1 + grade.saturation) / 255;
    const r = clamp(data[i] * scale + lift, 0, 1);
    const g = clamp(data[i + 1] * scale + lift, 0, 1);
    const b = clamp(data[i + 2] * scale + lift, 0, 1);
    const index = (Math.round(r * 16) + Math.round(g * 16) * 17 + Math.round(b * 16) * 289) * 3;
    data[i] = r * 255 * (1 - mix) + lut[index] * mix;
    data[i + 1] = g * 255 * (1 - mix) + lut[index + 1] * mix;
    data[i + 2] = b * 255 * (1 - mix) + lut[index + 2] * mix;
  }
  ctx.putImageData(image, 0, 0);
}

function paintFrame(ctx: Context, width: number, height: number, picture: Picture, recipe: Recipe) {
  const { aspect, rotation, flipX, flipY, x, y } = recipe.framing;
  const turned = rotation % 180 !== 0;
  const rw = turned ? picture.height : picture.width;
  const rh = turned ? picture.width : picture.height;
  const scale = (aspect === 'source' ? Math.min : Math.max)(width / rw, height / rh);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(width / 2 - x * Math.max(0, rw * scale - width) / 2, height / 2 - y * Math.max(0, rh * scale - height) / 2);
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  ctx.rotate(rotation * Math.PI / 180);
  picture.paint(ctx, -picture.width * scale / 2, -picture.height * scale / 2, picture.width * scale, picture.height * scale);
  ctx.restore();
}

function drawText(ctx: Context, text: string, x: number, y: number, size: number, maxWidth: number, color: string, background: boolean, opacity = 1) {
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.font = '700 ' + size + 'px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = text.split('\n').flatMap((paragraph) => {
    const chunks: string[] = [];
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > maxWidth) { chunks.push(line); line = word; }
      else line = next;
    }
    return [...chunks, line];
  }).slice(0, 4);
  const leading = size * 1.24;
  const start = y - (lines.length - 1) * leading / 2;
  if (background && lines.length) {
    const width = Math.min(maxWidth, Math.max(...lines.map((line) => ctx.measureText(line).width))) + size * .7;
    ctx.fillStyle = 'rgba(12, 14, 18, .78)';
    ctx.fillRect(x - width / 2, start - leading / 2, width, lines.length * leading);
  } else {
    ctx.shadowColor = 'rgba(0, 0, 0, .72)';
    ctx.shadowBlur = size * .2;
    ctx.shadowOffsetY = size * .05;
  }
  ctx.fillStyle = color;
  lines.forEach((line, i) => ctx.fillText(line, x, start + i * leading, maxWidth));
  ctx.restore();
}

export function createCompositor(canvas: Surface) {
  const ctx = context(canvas);
  const frame = makeSurface(2, 2);
  const glCanvas = makeSurface(2, 2);
  const grader = createGrader(glCanvas);
  return {
    draw(picture: Picture, recipe: Recipe, time: number) {
      const { width, height } = canvas;
      const { grade } = recipe;
      const graded = grade.brightness || grade.contrast || grade.saturation || (grade.look !== 'none' && grade.intensity);
      if (graded && grader) {
        if (frame.width !== width || frame.height !== height) {
          frame.width = glCanvas.width = width;
          frame.height = glCanvas.height = height;
        }
        paintFrame(context(frame), width, height, picture, recipe);
        if (grader.draw(frame, grade)) ctx.drawImage(glCanvas, 0, 0);
        else { ctx.drawImage(frame, 0, 0); gradePixels(ctx, width, height, grade); }
      } else {
        paintFrame(ctx, width, height, picture, recipe);
        if (graded) gradePixels(ctx, width, height, grade);
      }
      const short = Math.min(width, height);
      recipe.overlays.forEach((overlay) => drawText(ctx, overlay.text, width * overlay.x, height * overlay.y,
        short * overlay.size / 100, width * Math.min(.85, 1.95 * Math.min(overlay.x, 1 - overlay.x)), overlay.color, overlay.background, overlay.opacity));
      const cues = recipe.captions.filter(({ start, end }) => start <= time && time < end).slice(-3);
      if (cues.length) drawText(ctx, cues.map(({ text }) => text).join('\n'), width / 2, height * .86,
        short * recipe.captionStyle.size / 100, width * .85, recipe.captionStyle.color, recipe.captionStyle.background);
    },
    dispose() {
      grader?.dispose();
      frame.width = frame.height = glCanvas.width = glCanvas.height = 2;
    },
  };
}
