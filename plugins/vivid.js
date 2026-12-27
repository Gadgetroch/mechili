// Plugin: stronger low sun, cloud shadows, untiled grass, lit edges, sharper textures and image, richer colors, a title and a push at battle start, a red flash when the player loses health. Shaders are completed at compile time; no game code is touched.
(() => {
    const context = window.WebGL2RenderingContext?.prototype;
    if (!context) return;

    const touch = window.matchMedia('(pointer: coarse)').matches;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const CLOUD_STRENGTH = 0.45;
    const TITLE_MS = 1700;
    const HURT_MS = 900;
    const WATCH_MS = 250;
    // at the last level of sharp.js the machine is struggling: nothing expensive
    const SHARP_LAST_LEVEL = 2;

    function isSlow() {
        try {
            return JSON.parse(localStorage.getItem('melodan-sharp'))?.level >= SHARP_LAST_LEVEL;
        } catch {
            return false;
        }
    }

    // on touch, colors only: every addition costs on every pixel, and the game was too slow there
    const slow = touch || isSlow();
    const strong = !touch;
    const withClouds = strong && !still && !slow;
    const withSunlight = strong && !slow;
    const withSharpen = !slow;
    const withRim = strong && !slow;

    const NOISE = `
float melodanHash( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float melodanNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( melodanHash( i ), melodanHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( melodanHash( i + vec2( 0.0, 1.0 ) ), melodanHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
`;
    const CLOUD_PARS = `
uniform float melodanCloudTime;
uniform float melodanCloudStrength;
float melodanSun( vec3 view ) {
	if ( melodanCloudStrength <= 0.0 ) return 1.0;
	vec2 at = ( - view * mat3( viewMatrix ) + cameraPosition ).xz / 24.0 + melodanCloudTime * vec2( 0.085, 0.04 );
	float n = melodanNoise( at ) * 0.68 + melodanNoise( at * 2.3 + 17.0 ) * 0.32;
	return 1.0 - melodanCloudStrength * smoothstep( 0.46, 0.7, n );
}
`;
    // at dawn, golden hour and dusk the game lights the ground so little that its cast shadows don't show
    const SUNLIGHT_PARS = `
uniform float melodanSunlight;
float melodanGain( vec3 direction ) {
	float height = dot( direction, viewMatrix[ 1 ].xyz );
	return mix( 1.0, mix( 2.8, 1.3, smoothstep( 0.25, 0.8, height ) ), melodanSunlight );
}
`;
    const SHADOWED = /directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\(\s*directionalShadowMap[^;]*;/g;
    const SKY = /getHemisphereLightIrradiance\(\s*hemisphereLights\[ \d+ \],\s*geometryNormal\s*\)/g;
    const SUN = /getDirectionalLightInfo\(\s*directionalLight,\s*directLight\s*\);/g;
    const SUN_FUNCTION = /void getDirectionalLightInfo\(/;
    const VIEW = /varying vec3 vViewPosition;/;
    const GRADE = `
vec3 melodanGrade( vec3 c ) {
	float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float spread = max( c.r, max( c.g, c.b ) ) - min( c.r, min( c.g, c.b ) );
	c = mix( vec3( luma ), c, 1.0 + 0.08 * ( 1.0 - spread ) );
	// snow is already light: no gain or warm tint, or all its relief turns white
	float bright = smoothstep( 0.3, 0.7, luma );
	c = sqrt( clamp( c * mix( 1.22, 0.97, bright ), 0.0, 1.0 ) );
	c = mix( c, c * c * ( 3.0 - 2.0 * c ), 0.16 );
	c *= mix( mix( vec3( 0.965, 0.99, 1.045 ), vec3( 1.025, 1.0, 0.965 ), smoothstep( 0.1, 0.75, luma ) ), vec3( 1.0 ), bright );
	c = clamp( c + ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) / 255.0, 0.0, 1.0 );
	return c * c;
}
`;
    const TONE = /vec3 ACESFilmicToneMapping\s*\(\s*vec3 color\s*\)\s*\{[\s\S]*?return saturate\(\s*color\s*\);/;
    const FINAL = /gl_FragColor\s*=\s*texture2D\(\s*tDiffuse,\s*vUv\s*\);/;
    const SHARPEN = `
	vec2 melodanTexel = vUv / gl_FragCoord.xy;
	vec3 melodanN = texture2D( tDiffuse, vUv + vec2( 0.0, melodanTexel.y ) ).rgb, melodanS = texture2D( tDiffuse, vUv - vec2( 0.0, melodanTexel.y ) ).rgb;
	vec3 melodanE = texture2D( tDiffuse, vUv + vec2( melodanTexel.x, 0.0 ) ).rgb, melodanW = texture2D( tDiffuse, vUv - vec2( melodanTexel.x, 0.0 ) ).rgb;
	vec3 melodanLow = min( gl_FragColor.rgb, min( min( melodanN, melodanS ), min( melodanE, melodanW ) ) ), melodanHigh = max( gl_FragColor.rgb, max( max( melodanN, melodanS ), max( melodanE, melodanW ) ) );
	gl_FragColor.rgb = clamp( gl_FragColor.rgb + 0.45 * ( gl_FragColor.rgb - 0.25 * ( melodanN + melodanS + melodanE + melodanW ) ), melodanLow, melodanHigh );`;

    // relief: each area stands out a little from the average around it
    const CLARITY = `
	vec2 melodanWide = melodanTexel * 9.0;
	vec3 melodanAround = vec3( 0.0 );
	for ( int i = 0; i < 8; i ++ ) { float a = float( i ) * 0.7853982; melodanAround += min( texture2D( tDiffuse, vUv + vec2( cos( a ), sin( a ) ) * melodanWide ).rgb, vec3( 1.0 ) ); }
	float melodanRatio = ( dot( min( gl_FragColor.rgb, vec3( 1.0 ) ), vec3( 0.333 ) ) + 0.02 ) / ( dot( melodanAround, vec3( 0.0416 ) ) + 0.02 );
	gl_FragColor.rgb *= pow( clamp( melodanRatio, 0.6, 1.6 ), 0.22 );`;
    const MAP = 'texture2D( map, vMapUv );';
    // low-setting grass: a second read, rotated and shifted, takes over in patches
    const UNTILED = `texture2D( map, vMapUv, -0.4 );
	vec2 melodanPatch = vMapUv * 0.9;
	float melodanTurn = smoothstep( 0.4, 0.6, melodanNoise( melodanPatch ) * 0.6 + melodanNoise( melodanPatch * 2.7 + 9.0 ) * 0.4 );
	sampledDiffuseColor = mix( sampledDiffuseColor, texture2D( map, mat2( 0.7986, 0.6018, -0.6018, 0.7986 ) * vMapUv * 0.87 + 0.37, -0.4 ), melodanTurn );`;
    const OPAQUE = '#ifdef OPAQUE\ndiffuseColor.a = 1.0;';
    // a sky light on the edges; proportional to the lighting, so discreet at night
    const RIM = `
	outgoingLight += outgoingLight * vec3( 0.95, 1.0, 1.1 ) * 1.1 * pow( 1.0 - abs( dot( normalize( normal ), normalize( vViewPosition ) ) ), 2.5 );
`;

    // before the first function, so after the #define lines and the uniforms of three.js
    const beforeMain = (source, added) => source.replace(/void main\s*\(/, `${added}\nvoid main(`);

    function improve(source) {
        let better = source;
        if (TONE.test(better)) better = better.replace(TONE, (body) => GRADE + body.replace(/return saturate\(\s*color\s*\);$/, 'return melodanGrade( saturate( color ) );'));
        if (withSharpen && better.includes('ACES_FILMIC_TONE_MAPPING') && FINAL.test(better)) better = better.replace(FINAL, (line) => line + SHARPEN + CLARITY);
        SUN.lastIndex = 0;
        let added = '';
        if (withClouds && SUN.test(better) && VIEW.test(better) && better.includes('uniform mat4 viewMatrix')) {
            better = better.replace(SUN, (line) => `${line}\n\tdirectLight.color *= melodanSun( vViewPosition );`);
            added = NOISE + CLOUD_PARS;
        }
        SUN.lastIndex = 0;
        if (withSunlight && SUN.test(better) && better.includes('uniform mat4 viewMatrix')) {
            better = better.replace(SUN, (line) => `${line}\n\tdirectLight.color *= melodanGain( directLight.direction );`)
                // the game digs its shadows below zero: that dip keeps its original value, or walls in shade turn black
                .replace(SHADOWED, (line) => `${line}\n\tdirectLight.color = max( directLight.color, directLight.color / melodanGain( directLight.direction ) );`)
                .replace(SKY, (light) => `( ${light} * ( 1.0 - 0.16 * melodanSunlight ) )`);
            added += SUNLIGHT_PARS;
        }
        if (!touch && better.includes(MAP)) {
            const tiled = strong && better.includes('uniform sampler2D uMacro') && !better.includes('hexTileRGB');
            if (tiled && !added.includes(NOISE)) added += NOISE;
            better = better.replace(MAP, tiled ? UNTILED : 'texture2D( map, vMapUv, -0.4 );');
        }
        // the terrain has no outline: it would only whiten in the distance
        if (withRim && better.includes(OPAQUE) && SUN_FUNCTION.test(better) && VIEW.test(better) && /vec3 normal = /.test(better) && !better.includes('vGroundWorld') && !better.includes('uMacro')) better = better.replace(OPAQUE, RIM + OPAQUE);
        if (added) better = beforeMain(better, added);
        return better;
    }

    const originals = new WeakMap();
    let gradeProved = false;
    const { shaderSource, compileShader, getShaderParameter, useProgram } = context;

    context.shaderSource = function (shader, source) {
        const better = improve(source);
        // color alone is the same addition everywhere: proven once, it no longer slows loading
        if (better !== source && !(gradeProved && !/melodan(Sun|Gain|Texel|Turn)|outgoingLight \+= outgoingLight/.test(better))) originals.set(shader, source);
        return shaderSource.call(this, shader, better);
    };

    // a shader this chip rejects gets its original version back
    context.compileShader = function (shader) {
        compileShader.call(this, shader);
        if (!originals.has(shader)) return;
        if (!getShaderParameter.call(this, shader, this.COMPILE_STATUS) && !this.isContextLost()) {
            console.warn('melodan-vivid: shader rejected, using the original', this.getShaderInfoLog(shader));
            shaderSource.call(this, shader, originals.get(shader));
            compileShader.call(this, shader);
        } else {
            gradeProved = true;
        }
        originals.delete(shader);
    };

    const lights = new WeakMap();
    let wideContexts = new Set();

    function lightUniforms(gl, program) {
        if (lights.has(program)) return lights.get(program);
        const [time, strength, sunlight] = ['melodanCloudTime', 'melodanCloudStrength', 'melodanSunlight'].map((name) => gl.getUniformLocation(program, name));
        const found = time || sunlight ? { time, strength, sunlight } : null;
        lights.set(program, found);
        return found;
    }

    // interface icons have their own context: the strength stays at zero there
    if (withClouds || withSunlight) {
        context.useProgram = function (program) {
            useProgram.call(this, program);
            if (!program || !wideContexts.has(this)) return;
            const uniforms = lightUniforms(this, program);
            if (!uniforms) return;
            this.uniform1f(uniforms.time, (performance.now() / 1000) % 3600);
            this.uniform1f(uniforms.strength, CLOUD_STRENGTH);
            this.uniform1f(uniforms.sunlight, 1);
        };
    }

    const STYLE = `
.battle-title { position: fixed; inset: 0; z-index: 8000; display: grid; place-items: center; pointer-events: none; animation: battle-title-leaves .5s ${TITLE_MS - 500}ms forwards; }
.battle-title span { padding: .1em 1.2em; font-size: clamp(30px, 6vw, 68px); letter-spacing: .08em; color: #f6e7c3; text-shadow: 0 2px 0 #3a2a12, 0 0 26px rgb(255 170 60 / .55); background: linear-gradient(90deg, transparent, rgb(0 0 0 / .45) 25% 75%, transparent); animation: battle-title-word .45s cubic-bezier(.2, 1.4, .4, 1) both; }
canvas.battle-rush { animation: battle-rush .9s cubic-bezier(.2, .8, .3, 1); }
.battle-hurt { position: fixed; inset: 0; z-index: 7000; pointer-events: none; box-shadow: inset 0 0 18vmin rgb(200 20 10 / .6); animation: battle-hurt ${HURT_MS}ms ease-out forwards; }
@keyframes battle-rush { from { transform: scale(1.07); } }
@keyframes battle-hurt { from { opacity: 0; } 20% { opacity: 1; } to { opacity: 0; } }
@keyframes battle-title-word { from { opacity: 0; transform: scale(1.5); } }
@keyframes battle-title-leaves { to { opacity: 0; } }`;

    function showTitle(text) {
        const title = document.createElement('div');
        const word = document.createElement('span');
        title.className = 'battle-title';
        title.ariaHidden = 'true';
        word.textContent = text;
        title.append(word);
        document.body.append(title);
        setTimeout(() => title.remove(), TITLE_MS);
    }

    function rush(canvases) {
        for (const canvas of canvases) {
            canvas.classList.add('battle-rush');
            canvas.addEventListener('animationend', () => canvas.classList.remove('battle-rush'), { once: true });
        }
    }

    function showHurt() {
        const veil = Object.assign(document.createElement('div'), { className: 'battle-hurt', ariaHidden: 'true' });
        document.body.append(veil);
        setTimeout(() => veil.remove(), HURT_MS);
    }

    let fighting = false;
    let health = NaN;

    function watch() {
        const now = Boolean(document.querySelector('.mechili-topbar.battle'));
        // measuring the canvases forces a layout: only if the lighting uses it, or at battle start
        const wide = withClouds || withSunlight || (now && !fighting) ? [...document.querySelectorAll('canvas')].filter((one) => one.clientWidth >= window.innerWidth / 2) : [];
        wideContexts = new Set(wide.map((one) => gameCanvases.get(one)).filter(Boolean));
        // the first bar is the player's
        const left = Number(document.querySelector('.mechili-fightbar .hp-val')?.textContent || NaN);
        if (!still && document.visibilityState === 'visible') {
            if (now && !fighting) {
                showTitle('⚔️ To battle!');
                rush(wide);
            }
            if (now && left < health && !document.querySelector('.battle-hurt')) showHurt();
        }
        fighting = now;
        health = left;
    }

    // three.js announces every renderer to this object, meant for its debugging extension
    const gameCanvases = new WeakMap();
    (window.__THREE_DEVTOOLS__ ??= new EventTarget()).addEventListener('observe', ({ detail }) => {
        if (detail?.isWebGLRenderer) gameCanvases.set(detail.domElement, detail.getContext());
    });

    document.addEventListener('DOMContentLoaded', () => {
        document.head.append(Object.assign(document.createElement('style'), { textContent: STYLE }));
        setInterval(watch, WATCH_MS);
    });
})();
