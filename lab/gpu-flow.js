// Real-time 3D flow solver on the GPU (WebGL2).
//
// Regularized D3Q19 lattice Boltzmann with a Smagorinsky subgrid model, the
// same scheme as the elbow solver on the CPU. The 19 populations plus density
// live in five RGBA16F textures. Each z slice of the 3D grid is one tile of a
// 2D atlas, so one instanced draw advances the whole volume by one time step.
//
// Populations are stored as f_i - w_i. That keeps the values near zero, where
// half floats are precise, at half the memory traffic of 32-bit floats.

// Geometry in bore radii, origin at the valve, x downstream, stem along y.
// Shared by the solver (which cells are wall) and the renderer (what you see),
// so the picture and the physics cannot drift apart.
const FLOW_GEOMETRY = `
uniform int uType;      // 0 ball, 1 gate, 2 butterfly
uniform float uOpen;    // 0..1
const float RB=${Valves.RB.toFixed(4)}, GATE_TRAVEL=${Valves.GATE_TRAVEL.toFixed(4)}, DISC=${Valves.DISC.toFixed(4)};
vec3 boreFrame(vec3 p){ // x along the bore of a rotated ball
  float a=(1.-uOpen)*1.5707963, c=cos(a), s=sin(a);
  return vec3(c*p.x-s*p.z, p.y, s*p.x+c*p.z);
}
float sdBall(vec3 p){ return max(length(p)-RB, 1.-length(boreFrame(p).yz)); }
float sdGate(vec3 p){
  float y=p.y-GATE_TRAVEL*uOpen;
  float disc=length(vec2(y,p.z))-1.03;
  float slab=y>0.?max(abs(p.z)-1.03,y-1.35):disc;
  return max(slab, abs(p.x)-mix(.13,.23,clamp(.5+.5*y,0.,1.)));
}
float sdDisc(vec3 p){
  float a=(1.-uOpen)*1.5707963;
  vec3 n=vec3(sin(a),0.,cos(a));
  float s=dot(p,n), r=length(p-s*n);
  float plate=max(r-DISC, abs(s)-mix(.13,.045,clamp(r*r,0.,1.)));
  return min(plate, length(p-n*clamp(s,-.03,.03)-vec3(0.,p.y,0.))-.13);
}
// Negative inside the water.
float sdFluid(vec3 p){
  float pipe=length(p.yz)-1.;
  if(uType==0){
    float ball=length(p)-RB;
    return min(max(pipe,-ball), max(length(boreFrame(p).yz)-1.,ball));
  }
  return max(pipe, -(uType==1?sdGate(p):sdDisc(p)));
}
`

// Grid <-> atlas helpers. uDim is the grid size, uTiles the tile columns/rows.
const FLOW_ATLAS = `
uniform ivec3 uDim;
uniform ivec2 uTiles;
uniform float uCells;   // cells per bore radius
uniform float uInletX;  // distance from inlet to valve, in radii
ivec2 tileOf(int z){ return ivec2(z%uTiles.x, z/uTiles.x)*uDim.xy; }
ivec3 cellAt(ivec2 fc){ return ivec3(fc%uDim.xy, (fc.y/uDim.y)*uTiles.x+fc.x/uDim.x); }
vec3 toWorld(vec3 cell){ return vec3(cell.x/uCells-uInletX, (cell.y-.5*float(uDim.y))/uCells, (cell.z-.5*float(uDim.z))/uCells); }
vec3 toCell(vec3 p){ return vec3((p.x+uInletX)*uCells, p.y*uCells+.5*float(uDim.y), p.z*uCells+.5*float(uDim.z)); }
// Trilinear lookup: hardware bilinear in each of two tiles, mixed along z.
vec4 atlas(sampler2D t, vec3 cell){
  float z=clamp(cell.z-.5, 0., float(uDim.z)-1.001), z0=floor(z);
  vec2 xy=clamp(cell.xy, vec2(.5), vec2(uDim.xy)-.5), inv=1./vec2(uTiles*uDim.xy);
  vec2 a=vec2(tileOf(int(z0)))+xy, b=vec2(tileOf(int(z0)+1))+xy;
  return mix(textureLod(t,a*inv,0.), textureLod(t,b*inv,0.), z-z0);
}
`

const GpuFlow = (() => {
  const LENGTH = 14, INLET = 4.2 // domain length and inlet distance, radii
  const POP_SCALE = 64           // keeps tiny populations out of denormals
  const HEAD = '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2D;precision highp usampler2D;\n'

  // Direction order: rest, then opposite pairs (1,2) (3,4) ... (17,18).
  const E = [[0, 0, 0]]
  for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, -1, 0], [1, 0, 1], [1, 0, -1], [0, 1, 1], [0, 1, -1]]) E.push(e, e.map(v => -v || 0))
  const opposite = i => i === 0 ? 0 : i % 2 ? i + 1 : i - 1
  const chan = i => 'xyzw'[i % 4]

  // One quad per z slice. Slices outside the pipe only cover the ball cavity,
  // which skips most of the solid cells before any fragment runs.
  const SLICE_VS = HEAD + FLOW_ATLAS + `
void main(){
  int k=gl_InstanceID; float z=abs(toWorld(vec3(0.,0.,float(k)+.5)).z);
  vec2 q=vec2(gl_VertexID&1, gl_VertexID>>1);
  float x0=0., x1=float(uDim.x);
  if(z>1.+1.6/uCells){ x0=floor((uInletX-1.75)*uCells); x1=ceil((uInletX+1.75)*uCells); }
  vec2 px=vec2(tileOf(k))+vec2(mix(x0,x1,q.x), q.y*float(uDim.y));
  gl_Position=vec4(px/vec2(uTiles*uDim.xy)*2.-1.,0.,1.);
}`
  const FULL_VS = HEAD + `void main(){vec2 q=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(q*2.-1.,0.,1.);}`

  // Bit i-1 is set when the neighbour a population would stream in from is a
  // wall. Bit 18 marks the cell itself as wall.
  const MASK_FS = HEAD + FLOW_ATLAS + FLOW_GEOMETRY + `
layout(location=0) out uint o;
bool wall(ivec3 c){
  if(c.y<0||c.z<0||c.y>=uDim.y||c.z>=uDim.z) return true;
  return sdFluid(toWorld(vec3(c)+.5))>0.;
}
void main(){
  ivec3 c=cellAt(ivec2(gl_FragCoord.xy)); uint m=0u;
${E.slice(1).map((e, i) => `  if(wall(c-ivec3(${e}))) m|=${1 << i}u;`).join('\n')}
  if(wall(c)) m|=${1 << 18}u;
  o=m;
}`

  const POPS = `
layout(location=0) out vec4 o0;layout(location=1) out vec4 o1;layout(location=2) out vec4 o2;layout(location=3) out vec4 o3;layout(location=4) out vec4 o4;
// Second-order populations from density excess, momentum and momentum flux.
void emit(float d, vec3 j, vec3 D, vec3 O){ // D=(xx,yy,zz) O=(xy,xz,yz)
  float b=(d-1.5*(D.x+D.y+D.z))/36.; const float h=.125;
  vec3 a=2.*(b+h*D), m=j/6.;
  float s1=b+h*(D.x+D.y+2.*O.x), s2=b+h*(D.x+D.y-2.*O.x), s3=b+h*(D.x+D.z+2.*O.y);
  float s4=b+h*(D.x+D.z-2.*O.y), s5=b+h*(D.y+D.z+2.*O.z), s6=b+h*(D.y+D.z-2.*O.z);
  float m1=(j.x+j.y)/12., m2=(j.x-j.y)/12., m3=(j.x+j.z)/12., m4=(j.x-j.z)/12., m5=(j.y+j.z)/12., m6=(j.y-j.z)/12.;
  const float S=${POP_SCALE}.;
  o0=S*vec4(12.*b, a.x+m.x, a.x-m.x, a.y+m.y);
  o1=S*vec4(a.y-m.y, a.z+m.z, a.z-m.z, s1+m1);
  o2=S*vec4(s1-m1, s2+m2, s2-m2, s3+m3);
  o3=S*vec4(s3-m3, s4+m4, s4-m4, s5+m5);
  o4=S*vec4(s5-m5, s6+m6, s6-m6, d);
}
void equilibrium(float d, vec3 u){ float r=1.+d; emit(d, r*u, r*u*u, r*vec3(u.x*u.y,u.x*u.z,u.y*u.z)); }
`
  const SAMPLERS = 'uniform sampler2D uF0,uF1,uF2,uF3,uF4;\n'
  const moments = `
  float sx=f1+f2, sy=f3+f4, sz=f5+f6, a=f7+f8, b=f9+f10, c1=f11+f12, d1=f13+f14, e1=f15+f16, g1=f17+f18;
  float d=f0+sx+sy+sz+a+b+c1+d1+e1+g1;
  vec3 j=vec3(f1-f2+f7-f8+f9-f10+f11-f12+f13-f14, f3-f4+f7-f8-f9+f10+f15-f16+f17-f18, f5-f6+f11-f12-f13+f14+f15-f16-f17+f18);`
  const local = p => Array.from({ length: 5 }, (_, t) => `  vec4 F${t}=texelFetch(uF${t},${p},0)*${(1 / POP_SCALE).toFixed(8)};`).join('\n')

  const STEP_FS = HEAD + FLOW_ATLAS + SAMPLERS + `
uniform usampler2D uMask;
uniform float uIn, uTau, uRescale, uTime, uStir, uTurbulent, uRest;
` + POPS + `
void main(){
  ivec2 fc=ivec2(gl_FragCoord.xy); ivec3 c=cellAt(fc);
  uint m=texelFetch(uMask,fc,0).r;
  if((m&${1 << 18}u)!=0u){
    // Wall cells rest at the mean density of the water touching them, so a
    // cell uncovered by a moving valve starts without a pressure jolt.
    float sum=0., n=0.;
${[1, 2, 3, 4, 5, 6].map(i => `    if((m&${1 << (i - 1)}u)==0u){ivec3 q=clamp(c-ivec3(${E[i]}),ivec3(0),uDim-1);sum+=texelFetch(uF4,tileOf(q.z)+q.xy,0).w;n+=1.;}`).join('\n')}
    float d=(n>0.?sum/n:texelFetch(uF4,fc,0).w)*${(1 / POP_SCALE).toFixed(8)};
    emit(d,vec3(0.),vec3(0.),vec3(0.)); return;
  }
  if(c.x==0){
    // Inlet: prescribed profile, density from the first interior cell. Inflow
    // fades out if pressure climbs, which keeps a nearly shut valve stable.
    float d=texelFetch(uF4,fc+ivec2(1,0),0).w*${(1 / POP_SCALE).toFixed(8)};
    vec3 p=toWorld(vec3(c)+.5); float r2=min(1.,dot(p.yz,p.yz));
    float shape=mix(2.*(1.-r2), 1.2245*pow(max(0.,1.-sqrt(r2)),1./7.), uTurbulent);
    float t=uTime, w=uStir*(1.-r2);
    vec3 u=uIn*vec3(shape, w*(sin(2.1*t)+p.z*cos(3.7*t)), w*(sin(2.9*t+1.3)-p.y*cos(3.7*t)));
    u.x*=1.+w*sin(5.3*t+4.*p.y)*cos(4.1*t+3.*p.z);
    u*=clamp((.085-d)*40.,0.,1.);
    // Yield to pressure swings about the running mean. A rigid inlet would
    // reflect every wave and leave the pipe ringing like an organ.
    u.x+=.3*.57735*shape*clamp(uRest-d,-.03,.03);
    equilibrium(min(d,.09), u); return;
  }
  if(c.x==uDim.x-1){
    ivec2 q=fc-ivec2(1,0);
${local('q')}
    float f0=F0.x,f1=F0.y,f2=F0.z,f3=F0.w,f4=F1.x,f5=F1.y,f6=F1.z,f7=F1.w,f8=F2.x,f9=F2.y,f10=F2.z,f11=F2.w,f12=F3.x,f13=F3.y,f14=F3.z,f15=F3.w,f16=F4.x,f17=F4.y,f18=F4.z;
${moments}
    vec3 u=j/(1.+d); u.x=max(u.x,0.);
    equilibrium(0., u); return;
  }
${local('fc')}
  ivec2 up=tileOf(min(c.z+1,uDim.z-1))+c.xy, dn=tileOf(max(c.z-1,0))+c.xy;
  float f0=F0.x;
${E.slice(1).map((e, k) => {
    const i = k + 1, o = opposite(i), base = e[2] === 0 ? 'fc' : e[2] > 0 ? 'dn' : 'up'
    const fetch = `texelFetch(uF${i >> 2},${base}+ivec2(${-e[0] || 0},${-e[1] || 0}),0).${chan(i)}*${(1 / POP_SCALE).toFixed(8)}`
    return `  float f${i}=(m&${1 << k}u)!=0u?F${o >> 2}.${chan(o)}:${fetch};`
  }).join('\n')}
${moments}
  float r=1.+d; vec3 u=j/r;
  vec3 D=vec3(sx+a+b+c1+d1, sy+a+b+e1+g1, sz+c1+d1+e1+g1)-d/3.;
  vec3 O=vec3(a-b, c1-d1, e1-g1);
  vec3 nD=D-r*u*u, nO=O-r*vec3(u.x*u.y,u.x*u.z,u.y*u.z);
  // Changing the slow-motion factor rescales the stored field in place.
  float k=uRescale; u*=k; nD*=k*k; nO*=k*k; d*=k*k; r=1.+d;
  float speed=length(u); u*=min(1.,.3/max(speed,1e-6)); d=clamp(d,-.2,.2);
  float stress=sqrt(dot(nD,nD)+2.*dot(nO,nO));
  float sponge=clamp((float(c.x)-float(uDim.x)+1.6*uCells)/(1.6*uCells),0.,1.);
  float tau=uTau+.25*sponge*sponge;
  float w=1.-2./(tau+sqrt(tau*tau+18.*1.41421356*.0225*stress/r));
  emit(d, r*u, r*u*u+w*nD, r*vec3(u.x*u.y,u.x*u.z,u.y*u.z)+w*nO);
}`

  const START_FS = HEAD + FLOW_ATLAS + POPS + `uniform float uIn;
void main(){vec3 p=toWorld(vec3(cellAt(ivec2(gl_FragCoord.xy)))+.5);equilibrium(0.,vec3(uIn*step(length(p.yz),.98),0.,0.));}`

  // Velocity and density for display. Wall cells hold zero velocity.
  const MACRO_FS = HEAD + FLOW_ATLAS + SAMPLERS + `uniform usampler2D uMask;
layout(location=0) out vec4 o;
void main(){
  ivec2 fc=ivec2(gl_FragCoord.xy);
${local('fc')}
  if((texelFetch(uMask,fc,0).r&${1 << 18}u)!=0u){o=vec4(0.,0.,0.,F4.w);return;}
  float f0=F0.x,f1=F0.y,f2=F0.z,f3=F0.w,f4=F1.x,f5=F1.y,f6=F1.z,f7=F1.w,f8=F2.x,f9=F2.y,f10=F2.z,f11=F2.w,f12=F3.x,f13=F3.y,f14=F3.z,f15=F3.w,f16=F4.x,f17=F4.y,f18=F4.z;
${moments}
  o=vec4(j/(1.+d),d);
}`

  // Q criterion (rotation minus strain) and vorticity from central differences.
  const SWIRL_FS = HEAD + FLOW_ATLAS + `uniform sampler2D uField;uniform usampler2D uMask;
layout(location=0) out vec4 o;
vec3 V(ivec3 c){c=clamp(c,ivec3(0),uDim-1);return texelFetch(uField,tileOf(c.z)+c.xy,0).xyz;}
void main(){
  ivec2 fc=ivec2(gl_FragCoord.xy);
  if((texelFetch(uMask,fc,0).r&${1 << 18}u)!=0u){o=vec4(0.);return;}
  ivec3 c=cellAt(fc); const ivec2 e=ivec2(1,0);
  vec3 x=.5*(V(c+e.xyy)-V(c-e.xyy)), y=.5*(V(c+e.yxy)-V(c-e.yxy)), z=.5*(V(c+e.yyx)-V(c-e.yyx));
  float q=-.5*(x.x*x.x+y.y*y.y+z.z*z.z)-x.y*y.x-x.z*z.x-y.z*z.y;
  vec3 w=vec3(y.z-z.y, z.x-x.z, x.y-y.x);
  o=vec4(q*uCells*uCells, w*uCells);
}`

  // Dye rides the flow. The backward trace is second order (midpoint).
  const DYE_FS = HEAD + FLOW_ATLAS + `uniform sampler2D uField,uDye;uniform usampler2D uMask;
uniform float uSteps,uFeed,uFade;uniform vec3 uInk[5];
layout(location=0) out vec4 o;
void main(){
  ivec2 fc=ivec2(gl_FragCoord.xy); ivec3 c=cellAt(fc);
  if((texelFetch(uMask,fc,0).r&${1 << 18}u)!=0u){o=vec4(0.);return;}
  vec3 p=vec3(c)+.5;
  vec3 half1=p-.5*uSteps*atlas(uField,p).xyz;
  vec3 from=p-uSteps*atlas(uField,half1).xyz;
  o=from.x<.5?vec4(0.):atlas(uDye,from)*uFade;
  if(uFeed>0.&&c.x<3){
    vec2 w=toWorld(p).yz;
    for(int i=0;i<5;i++){
      vec2 at=i==0?vec2(0.):.6*vec2(cos(float(i)*1.5708-.7854),sin(float(i)*1.5708-.7854));
      float s=uFeed*smoothstep(.25,.13,length(w-at)); o=mix(o,vec4(uInk[i],1.),s);
    }
  }
}`

  // Cross-section averages: one output pixel per x plane.
  const PLANES_FS = HEAD + FLOW_ATLAS + `uniform sampler2D uField;uniform usampler2D uMask;
layout(location=0) out vec4 o;
void main(){
  int x=int(gl_FragCoord.x); vec4 s=vec4(0.);
  for(int k=0;k<uDim.z;k++){ ivec2 t=tileOf(k); for(int y=0;y<uDim.y;y++){
    ivec2 q=t+ivec2(x,y);
    if((texelFetch(uMask,q,0).r&${1 << 18}u)!=0u||abs(toWorld(vec3(x,y,k)+.5).z)>1.02) continue;
    vec4 f=texelFetch(uField,q,0);
    s+=vec4(f.x,0.,f.w,1.); s.y=max(s.y,length(f.xyz));
  }}
  o=s;
}`

  function compile(gl, vs, fs, label) {
    const program = gl.createProgram()
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, src); gl.compileShader(shader); gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    const uniforms = new Map()
    return {
      program, label,
      // Checked lazily: querying the status right away would stall the page.
      check() {
        if (gl.getProgramParameter(program, gl.LINK_STATUS) || gl.isContextLost()) return this
        const logs = gl.getAttachedShaders(program).map(s => gl.getShaderInfoLog(s)).join('\n')
        throw Error(label + ' shader: ' + (gl.getProgramInfoLog(program) || '') + logs)
      },
      at(name) {
        if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name))
        return uniforms.get(name)
      }
    }
  }
  function texture(gl, w, h, internal, format, type, filter) {
    const t = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, w, h)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    return t
  }
  function target(gl, textures) {
    const f = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0))
    gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i))
    return f
  }
  // Bind textures to consecutive units. Pairs of [uniform name, texture].
  function bind(gl, p, list) {
    list.forEach(([name, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(p.at(name), i)
    })
  }

  function supported(gl) {
    return !!gl && !!gl.getExtension('EXT_color_buffer_float') && gl.getParameter(gl.MAX_DRAW_BUFFERS) >= 5 && gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) >= 5
  }

  // Compile once per context. Grids of any size reuse the same programs.
  function programs(gl) {
    // Enables float render targets, not just a query.
    if (!supported(gl)) throw Error('Float render targets are unavailable.')
    return {
      mask: compile(gl, SLICE_VS, MASK_FS, 'mask'), step: compile(gl, SLICE_VS, STEP_FS, 'step'),
      start: compile(gl, SLICE_VS, START_FS, 'start'), macro: compile(gl, SLICE_VS, MACRO_FS, 'macro'),
      swirl: compile(gl, SLICE_VS, SWIRL_FS, 'swirl'), dye: compile(gl, SLICE_VS, DYE_FS, 'dye'),
      planes: compile(gl, FULL_VS, PLANES_FS, 'planes')
    }
  }

  function create(gl, prog, cellsAcross) {
    const N = cellsAcross, R = N / 2
    const nx = Math.round(LENGTH * R), ny = N + 2, nz = 2 * Math.ceil((Valves.RB + .02) * R) + 2
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const cols = Math.max(1, Math.min(Math.floor(limit / nx), Math.round(Math.sqrt(nz * ny / nx))))
    const rows = Math.ceil(nz / cols), W = cols * nx, H = rows * ny
    if (H > limit) throw Error('This grid is too large for the graphics device.')
    const half = (filter = gl.NEAREST) => texture(gl, W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, filter)
    const sides = [0, 1].map(() => { const t = Array.from({ length: 5 }, () => half()); return { t, fbo: target(gl, t) } })
    const mask = texture(gl, W, H, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, gl.NEAREST), maskFbo = target(gl, [mask])
    const field = half(gl.LINEAR), fieldFbo = target(gl, [field])
    const swirl = half(gl.LINEAR), swirlFbo = target(gl, [swirl])
    const dyes = [0, 1].map(() => { const t = half(gl.LINEAR); return { t, fbo: target(gl, [t]) } })
    const planes = texture(gl, nx, 1, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST), planesFbo = target(gl, [planes])
    const pbo = gl.createBuffer()

    let side = 0, dyeSide = 0, fence = null, time = 0, steps = 0
    const grid = p => {
      gl.uniform3i(p.at('uDim'), nx, ny, nz); gl.uniform2i(p.at('uTiles'), cols, rows)
      gl.uniform1f(p.at('uCells'), R); gl.uniform1f(p.at('uInletX'), INLET)
    }
    function pass(p, fbo, list, setup) {
      gl.useProgram(p.program); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H)
      gl.disable(gl.BLEND); grid(p); bind(gl, p, list)
      if (setup) setup(p)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nz)
    }
    const pops = () => sides[side].t.map((t, i) => ['uF' + i, t])

    const api = {
      N, R, nx, ny, nz, cols, rows, length: LENGTH, inlet: INLET, field, swirl,
      get dye() { return dyes[dyeSide].t }, get steps() { return steps },
      cells: nx * ny * nz, grid,
      reset(speed = 0) {
        for (const s of sides) pass(prog.start, s.fbo, [], p => gl.uniform1f(p.at('uIn'), speed))
        time = steps = 0; api.clearDye()
      },
      clearDye() {
        for (const d of dyes) { gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT) }
      },
      setGeometry(type, open) {
        pass(prog.mask, maskFbo, [], p => { gl.uniform1i(p.at('uType'), type); gl.uniform1f(p.at('uOpen'), open) })
      },
      // speed: inlet speed in lattice units. rescale: per-step factor on the
      // stored velocity when the unit conversion changes. rest: mean inlet
      // density excess, as last measured by takePlanes.
      advance(n, { speed, reynolds, rescale = 1, stir = .05, rest = 0 }) {
        const tau0 = .5 + 3 * Math.max(4e-4, speed * N / Math.max(reynolds, 1))
        const p = prog.step
        gl.useProgram(p.program); gl.viewport(0, 0, W, H); gl.disable(gl.BLEND); grid(p)
        gl.uniform1f(p.at('uTau'), tau0); gl.uniform1f(p.at('uRescale'), rescale); gl.uniform1f(p.at('uStir'), stir); gl.uniform1f(p.at('uRest'), rest)
        gl.uniform1f(p.at('uTurbulent'), Valves.clamp((reynolds - 2300) / 1700)); gl.uniform1f(p.at('uIn'), speed)
        for (let i = 0; i < n; i++) {
          time += speed / R
          gl.uniform1f(p.at('uTime'), time)
          bind(gl, p, [...pops(), ['uMask', mask]])
          side = 1 - side
          gl.bindFramebuffer(gl.FRAMEBUFFER, sides[side].fbo)
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, nz)
        }
        steps += n
      },
      publish(needSwirl) {
        pass(prog.macro, fieldFbo, [...pops(), ['uMask', mask]])
        if (needSwirl) pass(prog.swirl, swirlFbo, [['uField', field], ['uMask', mask]])
      },
      advectDye(n, feed, inks) {
        const from = dyes[dyeSide].t; dyeSide = 1 - dyeSide
        pass(prog.dye, dyes[dyeSide].fbo, [['uField', field], ['uDye', from], ['uMask', mask]], p => {
          gl.uniform1f(p.at('uSteps'), n); gl.uniform1f(p.at('uFeed'), feed); gl.uniform1f(p.at('uFade'), .9995); gl.uniform3fv(p.at('uInk'), inks)
        })
      },
      // Plane averages come back through a fence, so reading never stalls the
      // frame. Returns null until a result is ready.
      requestPlanes() {
        if (fence) return
        // Orphan the old storage: the driver may still be reading from it.
        const p = prog.planes
        gl.useProgram(p.program); gl.bindFramebuffer(gl.FRAMEBUFFER, planesFbo); gl.viewport(0, 0, nx, 1); gl.disable(gl.BLEND)
        grid(p); bind(gl, p, [['uField', field], ['uMask', mask]]); gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, nx * 16, gl.STREAM_READ); gl.readPixels(0, 0, nx, 1, gl.RGBA, gl.FLOAT, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush()
      },
      takePlanes() {
        if (!fence) return null
        const state = gl.clientWaitSync(fence, 0, 0)
        if (state !== gl.ALREADY_SIGNALED && state !== gl.CONDITION_SATISFIED) return null
        gl.deleteSync(fence); fence = null
        const data = new Float32Array(nx * 4)
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
        return data
      },
      dispose() {
        if (fence) gl.deleteSync(fence)
        for (const s of sides) { s.t.forEach(t => gl.deleteTexture(t)); gl.deleteFramebuffer(s.fbo) }
        for (const d of dyes) { gl.deleteTexture(d.t); gl.deleteFramebuffer(d.fbo) }
        for (const t of [mask, field, swirl, planes]) gl.deleteTexture(t)
        for (const f of [maskFbo, fieldFbo, swirlFbo, planesFbo]) gl.deleteFramebuffer(f)
        gl.deleteBuffer(pbo)
      }
    }
    api.reset()
    return api
  }
  return { create, programs, supported, compile, texture, target, bind, HEAD, FULL_VS }
})()
