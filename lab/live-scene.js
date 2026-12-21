// Renderer for the live valve. Four layers, back to front:
//   solids     ray-marched signed distances, cached until the view or valve moves
//   water      volume march through the solver field, every frame
//   tracers    GPU particles drawn as short streamlines, every frame
//   composite  tone mapping and glow
// World units are bore radii, the same frame as FLOW_GEOMETRY.
const LiveScene = (() => {
  const { HEAD, FULL_VS } = GpuFlow
  const FOV = Math.tan(13 * Math.PI / 180)
  const GAUGES = [-3.05, 7.6], GAUGE_Y = 2.55
  const LEVER_Y = 3.05, LEVER_END = 4.5, WHEEL_Y = 4.75

  const CAMERA = `
uniform vec3 uEye,uRight,uUp,uFwd; uniform vec2 uLens,uSize;
vec3 rayAt(vec2 px){ vec2 n=px/uSize*2.-1.; return normalize(uFwd+n.x*uLens.x*uRight+n.y*uLens.y*uUp); }
`
  const RAMPS = `
vec3 lin(vec3 c){return pow(c,vec3(2.2));}
vec3 heat(float t){
  t=clamp(t,0.,1.)*6.;
  vec3 a=vec3(.05,.13,.42),b=vec3(.06,.36,.93),c=vec3(.02,.74,.95),d=vec3(.20,.95,.76),e=vec3(1.,.89,.28),f=vec3(1.,.42,.16),g=vec3(1.,.93,.88);
  return lin(t<1.?mix(a,b,t):t<2.?mix(b,c,t-1.):t<3.?mix(c,d,t-2.):t<4.?mix(d,e,t-3.):t<5.?mix(e,f,t-4.):mix(f,g,t-5.));
}
vec3 split(float t){ // blue low, white middle, red high
  t=clamp(t,0.,1.);
  return lin(t<.5?mix(vec3(.10,.35,.98),vec3(.88,.95,1.),t*2.):mix(vec3(.88,.95,1.),vec3(1.,.22,.16),t*2.-1.));
}
`

  const SOLID_FS = HEAD + FLOW_GEOMETRY + CAMERA + `
uniform float uCutOn,uFast; uniform vec2 uCut,uJitter,uFace; uniform vec2 uGauge; uniform float uGlow;
layout(location=0) out vec4 o;
const float FAR=90.;
float hexagon(vec2 q,float r){q=abs(q);return max(q.x*.8660254+q.y*.5,q.y)-r;}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
float cut(vec3 p){return uCutOn>.5?dot(p.yz,uCut):-1e3;}
void put(inout vec2 a,float d,float m){if(d<a.x)a=vec2(d,m);}
vec3 gaugeFrame(vec3 p,float x){ // face looks toward the viewer
  p-=vec3(x,${GAUGE_Y.toFixed(2)},0.); return vec3(uFace.x*p.x-uFace.y*p.z, p.y, uFace.y*p.x+uFace.x*p.z);
}
// Returns distance and material: 1 copper 2 brass 3 chrome 4 red 5 seat
// 6 grip 7 steel 8 gauge face 9 dark.
vec2 scene(vec3 p){
  vec2 h=vec2(FAR,0.); float ax=abs(p.x), r=length(p.yz), c=cut(p);
  put(h, max(max(abs(r-1.0575)-.0575, (uType==2?.9:1.9)-ax), max(c,abs(p.x-2.8)-7.35)), 1.);
  for(int i=0;i<2;i++){
    float gx=i==0?${GAUGES[0].toFixed(2)}:${GAUGES[1].toFixed(2)};
    if(abs(p.x-gx)>1.6){ put(h,abs(p.x-gx)-1.15,7.); continue; } // safe bound, never a hit
    vec3 q=gaugeFrame(p,gx); float gr=length(q.xy);
    put(h, max(length(p.xz-vec2(gx,0.))-.17, max(1.-p.y,p.y-${(GAUGE_Y - .8).toFixed(2)})), 2.);
    put(h, max(max(abs(p.x-gx)-.34, abs(r-1.16)-.08),c), 2.);
    put(h, max(length(vec2(max(gr-.86,0.),max(abs(q.z)-.2,0.)))-.04, -max(gr-.79,.13-q.z)), 7.);
    put(h, max(gr-.8,abs(q.z-.08)-.05), 8.);
  }
  float body, inner=r-1.;
  if(uType==0){
    body=smin(length(p*vec3(1.,1.,1.))-1.93, max(hexagon(p.yz,1.52),ax-2.35), .35);
    body=min(body, max(length(p.xz)-.62, max(1.2-p.y,p.y-2.35)));
    body=max(body, -min(inner,length(p)-RB-.015));
    put(h, max(body,c), 2.);
    put(h, max(length(vec2(r-1.09,ax-1.17))-.115, c), 5.);
    put(h, max(sdBall(p),c), 3.);
    put(h, max(length(p.xz)-.19, max(1.42-p.y,p.y-3.2)), 7.);
    put(h, max(hexagon(p.xz,.44),abs(p.y-2.5)-.16), 7.);
  }else if(uType==1){
    float shell=smin(max(length(p.xz)-1.42,max(-1.35-p.y,p.y-3.55)), max(hexagon(p.yz,1.52),ax-2.35), .4);
    shell=min(shell, max(length(p.xz)-1.72, abs(p.y-1.75)-.2)-.03);
    shell=smin(shell, max(length(p.xz)-.52,max(3.3-p.y,p.y-4.05)), .25);
    body=max(shell, -min(inner, box(p-vec3(0.,1.2,0.),vec3(.27,2.27,1.07),.02)));
    put(h, max(body,c), 2.);
    put(h, sdGate(p)*.8, 7.);
    put(h, max(length(p.xz)-.13, max(1.2+GATE_TRAVEL*uOpen-p.y,p.y-${(WHEEL_Y + .1).toFixed(2)})), 7.);
    float a=uOpen*25.1327; vec3 q=vec3(cos(a)*p.x-sin(a)*p.z, p.y-${WHEEL_Y.toFixed(2)}, sin(a)*p.x+cos(a)*p.z);
    put(h, length(vec2(length(q.xz)-1.3-.05*cos(8.*atan(q.z,q.x)),q.y))-.15, 4.);
    put(h, min(box(q,vec3(1.25,.07,.11),.05),box(q,vec3(.11,.07,1.25),.05)), 4.);
    put(h, max(hexagon(p.xz,.36),abs(p.y-4.1)-.13), 7.);
  }else{
    body=max(r-1.72,ax-.4);
    body=min(body, max(r-2.02,abs(ax-.68)-.2)-.02);
    body=min(body, max(length(p.xz)-.42,max(1.4-p.y,p.y-2.55)));
    vec2 b=abs(p.yz); body=max(body,-inner);
    put(h, max(body,c), 2.);
    put(h, max(min(max(length(b-vec2(1.17))-.13,ax-1.15), max(hexagon(b-vec2(1.17),.22),abs(ax-1.)-.1)),c), 7.);
    put(h, max(abs(r-1.02)-.035,max(ax-.42,c)), 9.);
    put(h, max(sdDisc(p)*.75,abs(p.y)-1.5), 3.);
    put(h, max(length(p.xz)-.17, max(.9-p.y,p.y-3.2)), 7.);
    put(h, max(length(p.xz)-.8, abs(p.y-2.62)-.05), 7.);
  }
  if(uType!=1){
    vec3 q=boreFrame(p); q.y-=${LEVER_Y.toFixed(2)};
    put(h, box(q-vec3(1.05,0.,0.),vec3(1.5,.065,mix(.36,.24,clamp(q.x/2.,0.,1.))),.05), 7.);
    float g=clamp(q.x,1.95,${(LEVER_END - .3).toFixed(2)});
    put(h, length((q-vec3(g,0.,0.))*vec3(1.,1.5,1.))/1.25-.27-.018*cos(q.x*15.)*step(2.1,q.x), 4.);
    put(h, max(hexagon(q.xz,.3),abs(q.y-.13)-.09), 7.);
  }
  return h;
}
vec3 normalAt(vec3 p){
  const vec2 e=vec2(1.,-1.)*.0018;
  return normalize(e.xyy*scene(p+e.xyy).x+e.yyx*scene(p+e.yyx).x+e.yxy*scene(p+e.yxy).x+e.xxx*scene(p+e.xxx).x);
}
float panel(vec3 d,vec3 n,vec3 u,vec2 size,float soft){ // rectangular softbox
  float k=dot(d,n); if(k<=0.) return 0.; vec3 v=cross(n,u), q=d/k;
  vec2 a=abs(vec2(dot(q,u),dot(q,v)))-size;
  return smoothstep(soft,-soft,a.x)*smoothstep(soft,-soft,a.y);
}
vec3 studio(vec3 d,float rough){
  float s=.04+rough;
  vec3 c=mix(vec3(.012,.02,.035),vec3(.10,.15,.23),smoothstep(-.5,.9,d.y));
  c+=vec3(3.1,3.2,3.4)*panel(d,normalize(vec3(-.35,.9,.35)),normalize(vec3(1.,.38,0.)),vec2(1.1,.32),s)/(1.+3.*rough);
  c+=vec3(1.5,1.75,2.2)*panel(d,normalize(vec3(.75,.15,.65)),vec3(0.,1.,0.),vec2(.9,.12),s)/(1.+3.*rough);
  c+=vec3(1.7,1.2,.8)*panel(d,normalize(vec3(-.9,.05,.3)),vec3(0.,1.,0.),vec2(.8,.16),s)/(1.+3.*rough);
  c+=vec3(.35,.5,.8)*panel(d,normalize(vec3(0.,.2,-1.)),normalize(vec3(1.,0.,0.)),vec2(2.,.2),s);
  return c;
}
float shadow(vec3 p,vec3 l){
  // Estimates the closest pass between samples and starts at a random offset.
  // Fixed offsets draw contour rings. The antialiasing passes average the noise.
  float t=.03+.09*fract(52.9829189*fract(dot(gl_FragCoord.xy+uJitter*97.,vec2(.06711056,.00583715)))),k=1.,last=1e9;
  for(int i=0;i<26;i++){
    float d=scene(p+l*t).x, y=min(d*d/(2.*last),t*.5), near=sqrt(max(d*d-y*y,0.));
    k=min(k,9.*(d>0.?near:0.)/max(t-y,.01)); last=max(d,1e-3); t+=clamp(d*.8,.04,.4); if(k<.02||t>9.) break;
  }
  k=clamp(k,0.,1.); return k*k*(3.-2.*k);
}
float occlusion(vec3 p,vec3 n){
  float a=0.,w=1.; for(int i=1;i<5;i++){ float h=.11*float(i); a+=w*(h-scene(p+n*h).x); w*=.62; }
  return clamp(1.-1.5*a,0.,1.);
}
vec3 gaugeInk(vec3 p){
  int i=p.x<2.?0:1; vec3 q=gaugeFrame(p,i==0?${GAUGES[0].toFixed(2)}:${GAUGES[1].toFixed(2)}); float v=i==0?uGauge.x:uGauge.y;
  float r=length(q.xy), a=atan(q.x,-q.y); a=a<0.?a+6.2831853:a; // clockwise from the bottom
  float f=(6.2831853-a-.7854)/4.712389; // 0..1 across the 270 degree scale
  vec3 c=vec3(.90,.93,.96);
  float tick=abs(fract(f*10.+.5)-.5)/10.*4.712*r;
  if(f>-.004&&f<1.004){
    c=mix(c,vec3(.03,.05,.09),smoothstep(.022,.010,tick)*smoothstep(.50,.53,r)*smoothstep(.71,.69,r));
    c=mix(c,vec3(.85,.10,.06),smoothstep(.72,.74,r)*smoothstep(.78,.76,r)*step(.8,f));
  }
  float na=6.2831853-(.7854+4.712389*clamp(v,0.,1.)); vec2 dir=vec2(sin(na),-cos(na));
  float along=dot(q.xy,dir), across=abs(q.x*dir.y-q.y*dir.x);
  c=mix(c,vec3(.80,.05,.03),smoothstep(.045,.025,across+.03*along)*step(-.14,along)*step(along,.64));
  return mix(c,vec3(.06,.08,.12),smoothstep(.10,.08,r));
}
vec3 shade(vec3 p,vec3 rd,float m){
  vec3 n=normalAt(p), base; float metal=1.,rough=.12; float c=cut(p);
  bool section=c>-.004&&m!=4.&&m!=8.&&(m!=7.);
  if(m==1.){base=vec3(.86,.31,.13);rough=.16;}
  else if(m==2.){base=vec3(.80,.47,.12);rough=.2;}
  else if(m==3.){base=vec3(.80,.85,.90);rough=.06;}
  else if(m==4.){base=vec3(.72,.025,.02);metal=0.;rough=.10;}
  else if(m==5.){base=vec3(.80,.86,.90);metal=0.;rough=.4;}
  else if(m==7.){base=vec3(.56,.61,.67);rough=.2;}
  else if(m==8.){base=gaugeInk(p);metal=0.;rough=.05;}
  else {base=vec3(.02,.025,.03);metal=0.;rough=.5;}
  if(section){ // engineering section: matte face with hatching
    float s=abs(fract((p.x+(uCut.x*p.z-uCut.y*p.y)*sign(p.y+.001))*4.2)-.5);
    base=base*mix(.42,.80,smoothstep(.06,.14,s)); metal=.2; rough=.7;
  }
  float ao=occlusion(p,n); const vec3 key=normalize(vec3(-.45,.85,.5));
  float sh=uFast>.5?1.:shadow(p+n*.01,key);
  vec3 r=reflect(rd,n); float f=pow(clamp(1.+dot(rd,n),0.,1.),5.);
  vec3 F=mix(vec3(.04),base,metal); F+=(1.-F)*f*(1.-rough);
  vec3 diffuse=base*(1.-metal)*(max(dot(n,key),0.)*sh*vec3(1.9,1.85,1.75)+mix(vec3(.05,.06,.08),vec3(.22,.28,.36),n.y*.5+.5)*ao);
  vec3 spec=F*studio(r,rough)*mix(.35,1.,ao)*mix(.55,1.,sh);
  vec3 bounce=metal*base*(.10+.22*max(dot(n,key),0.)*sh)*ao;
  // Bright water spills light on the metal around it.
  float radius=length(p.yz), near=smoothstep(1.4,.98,radius)*step(-3.,p.x);
  // The wetted bore stays dark so the water reads clearly against it.
  float bore=radius<1.03&&m<2.5&&abs(p.x)<11.?.13:1.;
  return (diffuse+spec+bounce)*bore*.82+base*near*uGlow*vec3(.06,.20,.30);
}
vec3 backdrop(vec3 rd){
  float g=clamp(dot(rd,normalize(uFwd)),0.,1.);
  vec3 c=mix(vec3(.004,.008,.018),vec3(.020,.048,.085),smoothstep(.955,1.,g));
  float t=(-4.4-uEye.y)/rd.y;
  if(rd.y<0.&&t>0.){
    vec3 p=uEye+rd*t; float fade=exp(-.0032*dot(p.xz-vec2(2.8,0.),p.xz-vec2(2.8,0.)));
    vec2 w=fwidth(p.xz)*1.2+.012, q=abs(fract(p.xz*.5+.5)-.5)*2.; vec2 l=1.-smoothstep(vec2(0.),w,q);
    c+=fade*(vec3(.010,.026,.044)+vec3(.030,.075,.11)*max(l.x,l.y)*.55);
    if(uFast<.5) c*=mix(1.,smoothstep(0.,4.4,scene(p+vec3(0.,1.2,0.)).x),.75*fade);
  }
  return c;
}
void main(){
  vec2 px=gl_FragCoord.xy+uJitter; vec3 rd=rayAt(px);
  // Bounding slab keeps empty sky cheap.
  vec3 lo=vec3(-4.7,-2.2,-4.9),hi=vec3(10.3,5.2,4.9), a=(lo-uEye)/rd,b=(hi-uEye)/rd,n=min(a,b),f=max(a,b);
  float t=max(max(n.x,n.y),max(n.z,0.)), end=min(f.x,min(f.y,f.z)); vec2 hit=vec2(0.);
  if(t<end){
    for(int i=0;i<130;i++){ vec2 h=scene(uEye+rd*t); if(h.x<.0012*t*.06+.0006){hit=vec2(t,h.y);break;} t+=h.x*.92; if(t>end) break; }
  }
  if(hit.y>0.) o=vec4(shade(uEye+rd*hit.x,rd,hit.y),hit.x);
  else o=vec4(backdrop(rd),FAR);
}`

  const WATER_FS = HEAD + FLOW_GEOMETRY + FLOW_ATLAS + CAMERA + RAMPS + `
uniform sampler2D uField,uSwirl,uDye,uSolid; uniform int uMode; uniform float uTop,uVortex,uSeed,uSteps;
uniform vec2 uPress; uniform vec2 uVapor; // absolute pressure = x + y*density excess, in vapor pressures
layout(location=0) out vec4 o;
float hash(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}
void main(){
  vec3 rd=rayAt(gl_FragCoord.xy); float far=textureLod(uSolid,gl_FragCoord.xy/uSize,0.).a;
  // Enter the ball-radius cylinder, clipped to the ends of the domain.
  float R=uType==0?RB:1.; vec2 e=uEye.yz,d=rd.yz; float A=dot(d,d),B=dot(e,d),C=dot(e,e)-R*R,D=B*B-A*C;
  o=vec4(0.); if(D<=0.) return;
  D=sqrt(D); float t0=(-B-D)/A,t1=(-B+D)/A, x0=(-uInletX+.03-uEye.x)/rd.x,x1=(14.-uInletX-.03-uEye.x)/rd.x;
  t0=max(max(t0,min(x0,x1)),0.); t1=min(min(t1,max(x0,x1)),far); if(t1<=t0) return;
  float dt=2.1/uSteps, t=t0+dt*fract(hash(gl_FragCoord.xy)+uSeed*.618034); vec3 col=vec3(0.); float through=1.; bool first=true;
  for(int i=0;i<150;i++){
    if(t>=t1||through<.02) break;
    vec3 p=uEye+rd*t; float s=sdFluid(p);
    if(s>0.){ t+=max(s*.8,dt*.5); continue; }
    if(first){ // glint where the ray enters the water
      first=false; vec3 n=normalize(vec3(0.,p.yz)); float f=pow(clamp(1.+dot(rd,n),0.,1.),4.);
      vec3 h=normalize(normalize(vec3(-.35,.9,.45))-rd);
      col+=through*(vec3(.10,.28,.42)*f*.7+vec3(.8,.95,1.)*pow(max(dot(n,h),0.),260.)*.28); through*=1.-.25*f;
    }
    vec3 cell=toCell(p); vec4 v=atlas(uField,cell); float speed=length(v.xyz)/uTop, a; vec3 c;
    float edge=smoothstep(0.,-.05,s), core=smoothstep(.02,.13,-s);
    if(uMode==0){ a=.12+.45*speed+2.2*speed*speed; c=heat(speed)*(.62+.75*speed*speed); }
    else if(uMode==1){
      vec4 w=atlas(uSwirl,cell); float q=w.x*uVortex*core; a=.05+13.*smoothstep(.5,1.5,q); c=vec3(.02,.10,.22);
      if(q>.45){
        float g=1.1; vec3 n=-vec3(atlas(uSwirl,cell+vec3(g,0.,0.)).x-atlas(uSwirl,cell-vec3(g,0.,0.)).x, atlas(uSwirl,cell+vec3(0.,g,0.)).x-atlas(uSwirl,cell-vec3(0.,g,0.)).x, atlas(uSwirl,cell+vec3(0.,0.,g)).x-atlas(uSwirl,cell-vec3(0.,0.,g)).x);
        n/=max(length(n),1e-9);
        float l=.35+.75*max(dot(n,normalize(vec3(-.4,.8,.45))),0.); vec3 h=normalize(normalize(vec3(-.4,.8,.45))-rd);
        c=heat(.18+.8*speed)*l*1.05+vec3(.35)*pow(max(dot(n,h),0.),24.);
      }
    }
    else if(uMode==2){ float q=(v.w-uPress.x)/max(uPress.y-uPress.x,1e-5); a=.5+1.2*abs(q-.5); c=split(q)*(.42+.5*abs(q-.5)); }
    else { vec4 k=atlas(uDye,cell); a=.05+7.*k.a; c=(k.rgb*.95+vec3(.004,.02,.04))/max(k.a+.12,.001); }
    // Vapor: where local absolute pressure drops to the boiling point.
    float gas=smoothstep(6.,-3.,uVapor.x+uVapor.y*v.w); a+=gas*9.; c=mix(c,vec3(.95,1.02,1.06),gas);
    float k=1.-exp(-a*edge*dt); col+=through*k*c; through*=1.-k; t+=dt;
  }
  o=vec4(col,1.-through);
}`

  const MOVE_FS = HEAD + FLOW_GEOMETRY + FLOW_ATLAS + `
uniform sampler2D uField,uParticles; uniform float uSteps,uSeed,uAge;
layout(location=0) out vec4 o;
vec4 rand(vec2 p){vec4 q=fract(vec4(p.xyxy)*vec4(.1031,.1030,.0973,.1099)+uSeed*vec4(.754877,.569840,.413,.217));q+=dot(q,q.wzxy+33.33);return fract((q.xxyz+q.yzzw)*q.zywx);}
void main(){
  ivec2 id=ivec2(gl_FragCoord.xy); vec4 p=texelFetch(uParticles,id,0), r=rand(vec2(id)+.5);
  vec3 u=atlas(uField,p.xyz).xyz; u=atlas(uField,p.xyz+.5*uSteps*u).xyz; p.xyz+=uSteps*u; p.w+=uAge*(.6+.8*fract(float(id.x)*.618+float(id.y)*.383));
  if(p.w>=1.||p.x>float(uDim.x)-2.||sdFluid(toWorld(p.xyz))>.03){
    float q=sqrt(r.y)*.97,a=r.z*6.2831853, x=r.w<.42?r.x*.5:r.x*13.6;
    vec3 w=vec3(x-uInletX,q*cos(a),q*sin(a)); if(uType==0&&r.w>.9) w=vec3((r.x*2.-1.),(r.y*2.-1.),(r.z*2.-1.))*RB;
    p=vec4(toCell(w), sdFluid(w)<-.02?0.:1.);
  }
  o=p;
}`
  const TRAIL = 7
  const STREAK_VS = HEAD + FLOW_GEOMETRY + FLOW_ATLAS + CAMERA + `
uniform sampler2D uField,uParticles; uniform int uRow; uniform float uTrail,uTop,uWidth;
out float vSpeed,vAlpha,vDepth,vSide;
vec4 clip(vec3 p,out float z){ vec3 q=p-uEye; z=dot(q,uFwd); return vec4(dot(q,uRight)/uLens.x,dot(q,uUp)/uLens.y,.5*z,z); }
void main(){
  vec4 p=texelFetch(uParticles,ivec2(gl_InstanceID%uRow,gl_InstanceID/uRow),0);
  int k=gl_VertexID>>1; vec3 a=p.xyz, b; float h=uTrail/float(${TRAIL - 1});
  // Walk upstream along the instantaneous streamline.
  for(int i=0;i<${TRAIL - 1};i++){ if(i>=k) break; a-=h*atlas(uField,a).xyz; }
  vec3 u=atlas(uField,p.xyz).xyz; b=a-(length(u)>1e-7?normalize(atlas(uField,a).xyz+1e-9):vec3(1.,0.,0.));
  float z,zb; vec4 A=clip(toWorld(a),z), B=clip(toWorld(b),zb);
  vec2 dir=(A.xy/A.w-B.xy/B.w)*uSize; dir=length(dir)>1e-6?normalize(dir):vec2(1.,0.);
  float side=float(gl_VertexID&1)*2.-1., f=float(k)/float(${TRAIL - 1});
  A.xy+=vec2(-dir.y,dir.x)*side*uWidth*mix(1.,.35,f)/uSize*A.w*2.;
  gl_Position=p.w>=1.?vec4(2.,2.,2.,1.):A;
  vSpeed=length(u)/uTop; vAlpha=(1.-f)*sin(3.14159*clamp(p.w,0.,1.)); vDepth=length(toWorld(a)-uEye); vSide=side;
}`
  const STREAK_FS = HEAD + RAMPS + `
uniform sampler2D uSolid; uniform vec2 uSize; uniform float uGain; uniform int uMode;
in float vSpeed,vAlpha,vDepth,vSide; layout(location=0) out vec4 o;
void main(){
  if(vDepth>textureLod(uSolid,gl_FragCoord.xy/uSize,0.).a+.06) discard;
  vec3 c=uMode==0?heat(.12+.88*vSpeed)+.05:vec3(.45,.72,1.);
  float a=vAlpha*(1.-vSide*vSide*.6)*uGain*(.30+.9*min(vSpeed*1.6,1.));
  o=vec4(pow(c,vec3(.4545))*a,0.);
}`

  const COMPOSITE_FS = HEAD + `
uniform sampler2D uSolid,uWater; uniform vec2 uSize; layout(location=0) out vec4 o;
void main(){
  vec2 q=gl_FragCoord.xy/uSize; vec3 c=textureLod(uSolid,q,0.).rgb; vec4 w=texture(uWater,q);
  vec3 glow=textureLod(uWater,q,2.5).rgb*.05+textureLod(uWater,q,4.).rgb*.06+textureLod(uWater,q,5.5).rgb*.05;
  c=c*(1.-w.a)+w.rgb+glow;
  vec2 v=q-.5; c*=1.-.55*dot(v,v);
  c=(c*(2.51*c+.03))/(c*(2.43*c+.59)+.14); // ACES fit
  c=pow(clamp(c,0.,1.),vec3(.4545));
  c+=(fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.0671,.00584))))-.5)/255.; // dither
  o=vec4(c,1.);
}`

  function create(gl) {
    const { compile, texture, target, bind } = GpuFlow
    const prog = {
      solid: compile(gl, FULL_VS, SOLID_FS, 'solids'), water: compile(gl, FULL_VS, WATER_FS, 'water'),
      move: compile(gl, FULL_VS, MOVE_FS, 'tracer motion'), streak: compile(gl, STREAK_VS, STREAK_FS, 'tracers'),
      composite: compile(gl, FULL_VS, COMPOSITE_FS, 'composite')
    }
    let W = 1, H = 1, solid, solidFbo, water, waterFbo, ww = 1, wh = 1, samples = 0, key = '', frame = 0
    let particles = [], particleSide = 0, row = 0, cam = null
    const seedless = [[.5, .5], [.25, .75], [.75, .25], [.125, .375], [.625, .875], [.875, .125], [.375, .625], [.0625, .9375], [.9375, .4375], [.4375, .1875], [.6875, .5625], [.1875, .6875]]

    function resize(width, height, ratio, waterScale) {
      const w = Math.max(2, Math.round(width * ratio)), h = Math.max(2, Math.round(height * ratio))
      if (w === W && h === H && ww === Math.max(2, Math.round(w * waterScale))) return
      W = w; H = h; ww = Math.max(2, Math.round(w * waterScale)); wh = Math.max(2, Math.round(h * waterScale))
      for (const t of [solid, water]) if (t) gl.deleteTexture(t)
      for (const f of [solidFbo, waterFbo]) if (f) gl.deleteFramebuffer(f)
      solid = texture(gl, W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR); solidFbo = target(gl, [solid])
      // Mipmaps of the water layer double as a cheap wide glow.
      water = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, water)
      gl.texStorage2D(gl.TEXTURE_2D, 1 + Math.floor(Math.log2(Math.max(ww, wh))), gl.RGBA16F, ww, wh)
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
      waterFbo = target(gl, [water])
      samples = 0
    }
    function setParticles(n, flow) {
      for (const p of particles) { gl.deleteTexture(p.t); gl.deleteFramebuffer(p.fbo) }
      row = n
      const data = new Float32Array(n * n * 4)
      for (let i = 0; i < n * n; i++) {
        const r = Math.sqrt(Math.random()) * .96 * flow.R, a = Math.random() * 2 * Math.PI
        data.set([Math.random() * flow.nx, flow.ny / 2 + r * Math.cos(a), flow.nz / 2 + r * Math.sin(a), Math.random()], i * 4)
      }
      particles = [0, 1].map(() => {
        const t = texture(gl, n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.FLOAT, data)
        return { t, fbo: target(gl, [t]) }
      })
      particleSide = 0
    }
    // Orbit camera: azimuth from +z, elevation, distance, target in radii.
    function camera({ az, el, dist, target: c }) {
      const ce = Math.cos(el), f = [-Math.sin(az) * ce, -Math.sin(el), -Math.cos(az) * ce]
      const right = [Math.cos(az), 0, -Math.sin(az)]
      const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]]
      const lens = W > H ? [FOV * W / H, FOV] : [FOV, FOV * H / W]
      cam = { eye: c.map((v, i) => v - f[i] * dist), f, right, up, lens, az, el }
      const id = [az, el, dist, ...c].map(v => v.toFixed(4)).join()
      return id
    }
    function view(p, w = W, h = H) {
      gl.uniform3fv(p.at('uEye'), cam.eye); gl.uniform3fv(p.at('uRight'), cam.right); gl.uniform3fv(p.at('uUp'), cam.up); gl.uniform3fv(p.at('uFwd'), cam.f)
      gl.uniform2fv(p.at('uLens'), cam.lens); gl.uniform2f(p.at('uSize'), w, h)
    }
    const shape = (p, s) => { gl.uniform1i(p.at('uType'), s.type); gl.uniform1f(p.at('uOpen'), s.open) }
    function full(p, fbo, w, h) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, w, h); gl.useProgram(p.program)
    }

    // s: { type, open, cutaway, mode, streaks, top, press, vapor, vortex,
    //      gauges, steps, moving, quality, cameraKey }
    function draw(flow, s) {
      frame++
      const id = [s.cameraKey, s.type, s.open.toFixed(4), s.cutaway, W, H].join('|')
      const gaugeId = s.gauges.map(v => v.toFixed(2)).join()
      if (id + gaugeId !== key) { samples = 0; key = id + gaugeId }
      const limit = s.quality.samples
      if (samples < limit) {
        const p = prog.solid, j = seedless[samples % seedless.length]
        full(p, solidFbo, W, H); view(p); shape(p, s)
        // The section plane turns to face the viewer, tilting a little with
        // elevation so the stem always meets the half of the ball that stays.
        const side = Math.cos(cam.az) >= 0 ? 1 : -1, tilt = Math.max(-.2, Math.min(.2, cam.el * .3))
        gl.uniform2f(p.at('uCut'), Math.sin(tilt), side * Math.cos(tilt)); gl.uniform1f(p.at('uCutOn'), s.cutaway ? 1 : 0)
        gl.uniform2f(p.at('uFace'), Math.cos(cam.az), Math.sin(cam.az)); gl.uniform2f(p.at('uGauge'), ...s.gauges)
        gl.uniform2f(p.at('uJitter'), j[0] - .5, j[1] - .5); gl.uniform1f(p.at('uFast'), s.moving && s.quality.samples < 8 ? 1 : 0); gl.uniform1f(p.at('uGlow'), s.glow)
        if (samples) { gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, 1 / (samples + 1)); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA) } else gl.disable(gl.BLEND)
        gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.BLEND); samples++
      }
      let p = prog.water
      full(p, waterFbo, ww, wh); view(p, ww, wh); shape(p, s); flow.grid(p)
      bind(gl, p, [['uField', flow.field], ['uSwirl', flow.swirl], ['uDye', flow.dye], ['uSolid', solid]])
      gl.uniform1i(p.at('uMode'), s.mode); gl.uniform1f(p.at('uTop'), s.top); gl.uniform1f(p.at('uVortex'), s.vortex)
      gl.uniform1f(p.at('uSeed'), frame % 64); gl.uniform1f(p.at('uSteps'), s.quality.march)
      gl.uniform2f(p.at('uPress'), ...s.press); gl.uniform2f(p.at('uVapor'), ...s.vapor)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, water); gl.generateMipmap(gl.TEXTURE_2D)

      p = prog.composite
      full(p, null, W, H); gl.uniform2f(p.at('uSize'), W, H); bind(gl, p, [['uSolid', solid], ['uWater', water]])
      gl.drawArrays(gl.TRIANGLES, 0, 3)

      if (s.streaks) {
        if (s.steps > 0) {
          p = prog.move
          const from = particles[particleSide].t; particleSide = 1 - particleSide
          full(p, particles[particleSide].fbo, row, row); shape(p, s); flow.grid(p)
          bind(gl, p, [['uField', flow.field], ['uParticles', from]])
          gl.uniform1f(p.at('uSteps'), s.steps); gl.uniform1f(p.at('uSeed'), Math.random() * 100); gl.uniform1f(p.at('uAge'), 1 / 170)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
        p = prog.streak
        full(p, null, W, H); view(p); shape(p, s); flow.grid(p)
        bind(gl, p, [['uField', flow.field], ['uParticles', particles[particleSide].t], ['uSolid', solid]])
        gl.uniform1i(p.at('uRow'), row); gl.uniform1i(p.at('uMode'), s.mode); gl.uniform1f(p.at('uTop'), s.top)
        gl.uniform1f(p.at('uTrail'), s.trail); gl.uniform1f(p.at('uWidth'), s.width); gl.uniform1f(p.at('uGain'), s.gain)
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, TRAIL * 2, row * row)
        gl.disable(gl.BLEND)
      }
    }
    // Screen position in CSS pixels for a world point.
    function project(q, width, height) {
      const d = q.map((v, i) => v - cam.eye[i]), dot = v => d[0] * v[0] + d[1] * v[1] + d[2] * v[2], z = dot(cam.f)
      return [(dot(cam.right) / z / cam.lens[0] + 1) * width / 2, (1 - dot(cam.up) / z / cam.lens[1]) * height / 2, z]
    }
    function ray(x, y, width, height) {
      const nx = (x / width * 2 - 1) * cam.lens[0], ny = (1 - y / height * 2) * cam.lens[1]
      return { eye: cam.eye, dir: cam.f.map((v, i) => v + nx * cam.right[i] + ny * cam.up[i]) }
    }
    return { prog, resize, setParticles, camera, draw, project, ray, get samples() { return samples }, get camera3() { return cam } }
  }
  return { create, GAUGES, GAUGE_Y, LEVER_Y, LEVER_END, WHEEL_Y, FOV }
})()
