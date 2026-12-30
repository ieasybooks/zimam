// What the graphics card draws: a limewashed wall that takes a dye, cords of twisted wool on it, and a brass ring.
import { M } from './rope'

export const BODY = 104
export const TAIL = 6

const NOISE = `
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+1.),f.x),f.y);}`

export const YARN_VS = `#version 300 es
precision highp float;precision highp sampler2D;
uniform sampler2D pts;uniform vec2 S;uniform int far;uniform vec2 sun;
out vec2 q;out vec2 dir;flat out int id;flat out int sh;out float al;out float tail;out float rad;out float lum;out float ends;
vec4 at(int i,int k){return texelFetch(pts,ivec2(clamp(i,0,${M - 1})*2+k,id),0);}
float turn(vec2 a,vec2 b,vec2 c){vec2 u=b-a,v=c-b;float l=length(u)*length(v)*(length(u)+length(v))*.5;return l>.01?(u.x*v.y-u.y*v.x)/l:0.;}
void main(){
  int inst=gl_InstanceID;if(far==1){id=inst;sh=2;}else{id=inst/2;sh=1-inst%2;}
  int row=gl_VertexID/2;float side=float(gl_VertexID%2)*2.-1.;
  float s=min(1.,float(row)/${BODY}.),e=max(0.,float(row-${BODY})/${TAIL}.);
  float f=s*${M - 1}.;int i=min(int(f),${M - 2});float t=f-float(i);
  vec4 a=at(i-1,0),b=at(i,0),c=at(i+1,0),d=at(i+2,0);
  if(i==0)a=2.*b-c;if(i==${M - 2})d=2.*c-b;
  vec4 p=.5*((2.*b)+(c-a)*t+(2.*a-5.*b+4.*c-d)*t*t+(3.*b-a-3.*c+d)*t*t*t);
  vec2 T=.5*((c.xy-a.xy)+2.*(2.*a.xy-5.*b.xy+4.*c.xy-d.xy)*t+3.*(3.*b.xy-a.xy-3.*c.xy+d.xy)*t*t);
  // How sharply it bends here, so its inner side can stop at the middle of the bend instead of folding over.
  float tl=max(length(T),.001),bend=mix(turn(a.xy,b.xy,c.xy),turn(b.xy,c.xy,d.xy),t);
  T=tl>.001?T/tl:vec2(0,1);
  vec4 g=mix(at(i,1),at(i+1,1),t);float all=at(${M - 1},1).x;float fin=g.z*smoothstep(${M - 1}.-2.6,${M - 1}.-.1,f);
  float w=max(0.,mix(b.z,c.z,t));tail=e;al=sh==0?1.:smoothstep(1.2,3.6,w)*(sh==1?g.w*(1.-fin*.7):g.w*g.w*(1.-fin));lum=g.y;rad=w;dir=T;
  // The frayed end: past the last point, along the way the cord was going.
  float len=w*7.*g.z;p.xy+=T*e*len;float L=g.x+e*len;
  // How near a cut end is, in half widths, so an end without a fray is round.
  ends=min(g.x/max(w,.1),g.z>.5?9.:(all-g.x)/max(w,.1));
  float over=1.3+e*1.1;
  if(sh>0){float blur=sh==2?w*1.5+p.w*.27:w*.7+2.;p.xy+=sun*(sh==2?p.w:w*.75+1.5);w=w>.4?w+blur:0.;over=1.;if(e>0.)w=0.;}
  if(g.z<.02&&e>0.)w=0.;
  float half_=w*over;if(bend*side>0.&&e<=0.)half_=min(half_,.7/abs(bend));
  if(sh>0)al/=1.+pow(half_*abs(bend),2.)*1.5;
  vec2 P=p.xy+vec2(-T.y,T.x)*side*half_;q=vec2(side*over,L);
  gl_Position=vec4(P.x/S.x*2.-1.,1.-P.y/S.y*2.,0.,1.);
}`

export const YARN_FS = `#version 300 es
precision highp float;precision highp int;
in vec2 q;in vec2 dir;flat in int id;flat in int sh;in float al;in float tail;in float rad;in float lum;in float ends;
uniform vec3 dye[7];uniform ivec4 look[80];uniform vec3 wall;uniform vec2 light;out vec4 o;${NOISE}
void main(){
  if(rad<.05||al<.004)discard;
  if(sh>0){float a=1.-smoothstep(.0,1.,abs(q.x));a=a*a*(3.-2.*a);a*=sh==2?.3:.46;a*=1.-tail*.6;o=vec4(wall*.1*a*al,a*al);return;}
  ivec4 k=look[id];float sd=float(id)*7.31,v=q.x,r=max(rad,.6),L=q.y,px=max(fwidth(q.x),.0001);
  vec2 N2=vec2(-dir.y,dir.x);vec3 col;float a;
  if(tail<=.0001||(tail<.12&&abs(v)<1.)){
    float c=clamp(v,-1.,1.),th=asin(c),nz=sqrt(max(0.,1.-c*c));
    // Three plies, twisted. ph counts plies round the cord and along it.
    float ph=(th/6.2832+L/(r*8.2))*3.,pl=floor(ph),t=fract(ph),m=2.*t-1.;
    // Too fine for the screen: the plies fade into their average instead of flickering.
    float fine=smoothstep(.32,.9,fwidth(ph)*1.);
    float bulge=mix(sqrt(max(0.,1.-m*m*.94)),.78,fine),edge=.9+.1*bulge;
    float hair=mix(ns(vec2(m*3.4+L/r*1.1+pl*5.3+sd,L/r*.55-m*1.7+sd)),.5,fine);
    float hair2=mix(ns(vec2(m*8.+L/r*2.6+pl*9.1,L/r*1.3+sd*3.)),.5,fine);
    vec3 n=normalize(vec3(c,0.,nz)+.62*m*(1.-fine)*vec3(.74*nz,.62,-.74*c)+vec3(0,.35*(hair-.5),0));
    vec3 l=normalize(vec3(dot(light,N2),dot(light,dir),.78));
    float d=clamp((dot(n,l)+.28)/1.28,0.,1.),occ=mix(smoothstep(0.,.34,min(t,1.-t))*.62+.38,.84,fine);
    int which=int(mod(pl+300.,3.))==2?k.y:k.x;vec3 base=mix(dye[which],dye[k.x]*.667+dye[k.y]*.333,fine);
    base*=.72+.5*hair+.22*hair2;base*=.92+.16*h(vec2(sd,3.));
    vec3 amb=mix(vec3(.42),wall*1.2+.08,.5);
    col=base*(amb*(.55+.45*nz)*occ+vec3(1.12,1.,.82)*d*d*1.14*occ);
    float rim=pow(1.-nz,2.4);col+=base*rim*.5*(.4+.6*d);col+=vec3(.05,.045,.035)*pow(max(0.,dot(reflect(-l,n),vec3(0,0,1))),9.)*(.4+hair2);
    a=1.-smoothstep(edge-px*1.1,edge+px*.5,abs(v));
    // Stray fibers outside the outline, where there are pixels to see them.
    if(abs(v)>edge-px*1.5){float z=h(vec2(floor(L/(r*.22)),sd+sign(v)));float up=(abs(v)-edge)/.3;float f=smoothstep(.62,.95,ns(vec2(L/r*4.5+up*1.4*sign(v)+sd,up*.8+sd)))*(1.-up)*.5*step(3.,r)*step(.3,z);if(f>a){a=f;col=base*(.5+.6*d);}}
    if(ends<1.){float e=length(vec2(v,1.-ends));a*=1.-smoothstep(1.-px*1.2,1.+px*.3,e);}
  } else {
    // Unspun: the yarn opens into strands of different lengths, under two turns of thread.
    float open=smoothstep(.0,.55,tail),u=v/(1.02+1.25*tail*1.05),m=9.;
    float wob=(ns(vec2(tail*2.6+sd,u*3.+sd))-.5)*1.5*tail;float x=(u*.5+.5)*m+wob,fi=floor(x),fr=fract(x)-.5;
    float len=.48+.52*h(vec2(fi,sd)),thin=mix(.62,.26,open)*(1.-smoothstep(len-.16,len,tail));
    float pxx=max(fwidth(x),.001);a=(1.-smoothstep(thin-pxx,thin+pxx*.3,abs(fr)))*step(abs(u),1.);
    a=mix(1.-smoothstep(1.-px*1.5,1.,abs(v)),a,open);
    vec3 base=dye[int(mod(fi+30.,3.))==1?k.y:k.x];vec3 l=normalize(vec3(dot(light,N2),dot(light,dir),.78));
    vec3 n=normalize(vec3(mix(v,fr*2.2,open),0.,.75));float d=clamp((dot(n,l)+.3)/1.3,0.,1.);
    col=base*(mix(vec3(.42),wall*1.2+.08,.5)*.8+vec3(1.1,.99,.82)*d*d*1.1)*(.8+.4*h(vec2(fi,sd+9.)));
  }
  // The whipping that keeps a cord from coming undone all the way.
  if(tail>.0001&&tail<.16&&abs(v)<1.08){float c=clamp(v/1.06,-1.,1.),nz=sqrt(1.-c*c),t=fract(tail/.16*4.);vec3 l=normalize(vec3(dot(light,N2),dot(light,dir),.78));vec3 n=normalize(vec3(c,(t-.5)*1.1,nz));float d=clamp((dot(n,l)+.28)/1.28,0.,1.);col=dye[k.z]*(vec3(.36)+vec3(1.1,1.03,.92)*d*d*1.1)*(.5+.5*smoothstep(0.,.3,min(t,1.-t)));a=1.-smoothstep(1.06-px*1.4,1.06,abs(v));}
  col*=lum;col=pow(clamp(col,0.,1.),vec3(1./2.2));o=vec4(col*a*al,a*al);
}`

export const RING_VS = `#version 300 es
uniform vec4 box;uniform vec2 S;out vec2 q;void main(){vec2 c=vec2(gl_VertexID%2,gl_VertexID/2)*2.-1.;q=c*box.w;vec2 P=box.xy+c*box.z;gl_Position=vec4(P.x/S.x*2.-1.,1.-P.y/S.y*2.,0.,1.);}`
// Found by walking a ray to it. The half behind the cords is drawn before them, the half in front after.
export const RING_FS = `#version 300 es
precision highp float;in vec2 q;uniform vec2 turn;uniform float tube,mode;uniform vec3 wall;uniform vec2 light;out vec4 o;
vec3 rx(vec3 p,float a){float s=sin(a),c=cos(a);return vec3(p.x,c*p.y-s*p.z,s*p.y+c*p.z);}
vec3 ry(vec3 p,float a){float s=sin(a),c=cos(a);return vec3(c*p.x+s*p.z,p.y,c*p.z-s*p.x);}
vec3 loc(vec3 p){return rx(ry(p,turn.x),turn.y);}
float sd(vec3 p){p=loc(p);return length(vec2(length(p.xy)-1.,p.z))-tube;}${NOISE}
vec3 room(vec3 r){float u=r.y;vec3 near=mix(wall,vec3(dot(wall,vec3(.33))),.7);vec3 c=mix(near*.55+.04,near*1.1+.16,smoothstep(-1.,1.,u));
  c+=vec3(1.5,1.42,1.28)*smoothstep(.55,.8,dot(r,normalize(vec3(-.55,.62,.55))));c+=vec3(.85,.8,.75)*smoothstep(.93,.97,dot(r,normalize(vec3(.75,.1,.62))));
  c*=1.-.75*smoothstep(.12,.0,abs(u+.12))*.6;return c;}
void main(){vec2 p=vec2(q.x,-q.y);
  if(mode>1.5){float m=9.;for(int i=0;i<28;i++){vec3 w=vec3(p,float(i)/14.-1.);m=min(m,sd(w));}float a=(1.-smoothstep(-.06,.34,m))*.38;o=vec4(wall*.1*a,a);return;}
  float z=1.7,m=9.;bool hit=false;vec3 w;
  // Front to back: the first hit in the half that's asked for.
  if(mode<.5)z=0.;
  float zend=mode<.5?-1.7:0.;
  for(int i=0;i<44;i++){w=vec3(p,z);float d=sd(w);m=min(m,d);if(d<.002){hit=true;break;}z-=max(d*.9,.002);if(z<zend)break;}
  float px=fwidth(q.x)*1.2;float a=hit?1.:1.-smoothstep(0.,px,m);if(a<.01)discard;
  vec2 e=vec2(.002,0);vec3 n=normalize(vec3(sd(w+e.xyy)-sd(w-e.xyy),sd(w+e.yxy)-sd(w-e.yxy),sd(w+e.yyx)-sd(w-e.yyx)));
  vec3 lp=loc(w);float ang=atan(lp.y,lp.x);float wear=ns(vec2(ang*9.,lp.z*22.))*.5+ns(vec2(ang*42.,lp.z*70.))*.5;n=normalize(n+(wear-.5)*.09);
  vec3 r=reflect(vec3(0,0,-1),n);vec3 brass=vec3(.86,.52,.17);float fr=pow(1.-max(0.,n.z),4.);
  vec3 c=room(r)*mix(brass,vec3(1.,.9,.7),fr*.6)*(.82+.3*wear);c+=brass*.2;c*=.62+.38*smoothstep(-.9,.5,n.z*.4+n.y*.6);
  if(mode<.5)c*=.55;c=c/(1.+c*.28);c=pow(clamp(c,0.,1.),vec3(1./2.2));o=vec4(c*a,a);}`

export const FULL_VS = `#version 300 es
out vec2 u;void main(){vec2 c=vec2(gl_VertexID%2,gl_VertexID/2);u=c;gl_Position=vec4(c*2.-1.,0.,1.);}`

// The plaster, made once and used as a picture that repeats: r and g are its relief, b how the lime took the pigment,
// a the grain.
export const PLASTER_FS = `#version 300 es
precision highp float;in vec2 u;out vec4 o;
float h(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x*31.7);}
float pn(vec2 p,vec2 per){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);vec2 a=mod(i,per),b=mod(i+1.,per);
  return mix(mix(h(a),h(vec2(b.x,a.y)),f.x),mix(h(vec2(a.x,b.y)),h(b),f.x),f.y);}
float fbm(vec2 p,vec2 s,int n){float a=.5,v=0.,t=0.;for(int i=0;i<n;i++){v+=a*pn(p*s+float(i)*17.,s);t+=a;a*=.52;s*=2.;}return v/t;}
float relief(vec2 p){
  // A wide brush, crossed: long strokes one way and the other, over a trowelled wall.
  vec2 w=vec2(fbm(p,vec2(4,4),3),fbm(p+.37,vec2(4,4),3))*.05;
  float a=fbm(p+w,vec2(5,46),4),b=fbm(p.yx+w+.21,vec2(4,40),4),m=smoothstep(.36,.64,fbm(p+.6,vec2(5,5),3));
  return mix(a,b,m)*.55+fbm(p,vec2(9,9),5)*.45;}
void main(){float e=1./1024.;float c=relief(u);
  vec2 g=vec2(relief(u+vec2(e,0))-c,relief(u+vec2(0,e))-c)*26.;
  float pig=fbm(u+vec2(fbm(u,vec2(3,3),3),fbm(u+.5,vec2(3,3),3))*.18,vec2(4,4),6);
  o=vec4(clamp(g*.5+.5,0.,1.),pig,h(u*1024.+.5));}`

// The dyes on the wall. Each front brings one in: type 1 from a line across the page downward, type 2 from a place
// outward, type 3 everywhere at once.
export const WALL_FS = `#version 300 es
precision highp float;in vec2 u;uniform vec2 S;uniform sampler2D lime;uniform vec3 base;uniform vec4 front[4];uniform vec3 tint[4];uniform float bar,rail;out vec4 o;
void main(){vec2 p=vec2(u.x,1.-u.y)*S;
  vec4 a=texture(lime,p/760.),b=texture(lime,p.yx/1410.+.31);
  vec3 c=base;float wet=0.;
  for(int i=0;i<4;i++){vec4 f=front[i];if(f.x<.5)continue;
    if(f.x>2.5){c=mix(c,tint[i],f.w);continue;}
    vec2 k=f.x<1.5?vec2(p.x,p.y-f.z):p-f.yz;
    // Every dye has an edge of its own.
    vec2 z=k+tint[i].rb*1900.;vec4 n=texture(lime,z/1300.+.13),m=texture(lime,z/420.+.7);
    float e=(f.x<1.5?k.y:f.w-length(k*vec2(1.,1.06)));
    e+=(n.b-.5)*(f.x<1.5?120.:210.)+(m.b-.5)*46.+(a.r-.5)*14.;
    float t=smoothstep(-2.5,3.5,e);
    c=mix(c*(1.-.1*smoothstep(-26.,0.,e)*(1.-t)),tint[i],t);
    // The dye gathers where it dries.
    wet=max(wet*(1.-t),exp(-max(e,0.)/11.)*t);
  }
  float pig=(a.b*.6+b.b*.4)-.5;vec2 g=(a.rg-.5)*.65+(b.gr-.5)*.45;
  float lit=dot(g,vec2(-.55,-.7));
  c*=1.+pig*.34+lit*.34;c*=1.-wet*.2;c+=pig*.012;
  vec2 q=p/S;c*=1.+.2*exp(-dot((q-vec2(.1,.0))*vec2(1.1,1.4),(q-vec2(.1,.0))*vec2(1.1,1.4))*1.7)-.3*smoothstep(.55,1.5,length((q-vec2(.05,.0))*vec2(.95,1.05)));
  if(rail>.5){float d=p.y-bar;c*=1.05+.07*(1.-p.y/bar);c*=1.-.22*smoothstep(-2.,0.,d);c+=.03*smoothstep(-4.,-3.,d)*smoothstep(-2.,-3.,d);}
  c=pow(clamp(c,0.,1.),vec3(1./2.2));c+=(a.a-.5)*.022;o=vec4(c,1.);}`
