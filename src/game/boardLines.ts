import { Color, MeshBasicMaterial, Vector2, Vector3, Vector4 } from 'three';

/** left, top, right, bottom in overlay pixels (top = the far, -z side) */
export type BoardRect = readonly [number, number, number, number];

export interface BoardStroke {
    /** the outer edge of the stroke; a line is a rect as thick as the line */
    rect: BoardRect;
    /** how thick the outline is; at least half the rect = filled */
    width: number;
    color: string;
    /** dash and gap along z, in pixels */
    dash?: readonly [number, number];
}

export interface BoardLayer {
    /** the overlay's size in pixels */
    size: readonly [number, number];
    /** single-cell lines: every `cell` pixels inside `area`, only on the `clip` rects */
    grid?: { cell: number; area: BoardRect; width: number; color: string; clip: readonly BoardRect[] };
    /** everything outside the `clip` rects filled */
    shade?: { color: string; clip: readonly BoardRect[] };
    /** drawn on top, in order */
    strokes?: readonly BoardStroke[];
}

const MAX_CLIP = 4;
const MAX_STROKES = 8;

const LINES_GLSL = /* glsl */ `
uniform vec4 uBlClip[ ${MAX_CLIP} ];
uniform vec4 uBlShade;
uniform vec4 uBlGrid;
uniform vec4 uBlGridArea;
uniform vec2 uBlGridCell;
uniform vec4 uBlRect[ ${MAX_STROKES} ];
uniform vec4 uBlColor[ ${MAX_STROKES} ];
uniform vec3 uBlStroke[ ${MAX_STROKES} ];
varying vec2 vBoardPx;
// how much of this pixel's footprint lies between lo and hi: exact, so a far line fades instead of flickering
vec2 blSpan( vec2 lo, vec2 hi, vec2 foot ) {
	return clamp( ( min( vBoardPx + foot * 0.5, hi ) - max( vBoardPx - foot * 0.5, lo ) ) / foot, 0.0, 1.0 );
}
float blBox( vec4 r, vec2 foot ) {
	vec2 s = blSpan( r.xy, r.zw, foot );
	return s.x * s.y;
}
vec4 blOver( vec4 under, vec4 over ) {
	float a = over.a + under.a * ( 1.0 - over.a );
	return vec4( ( over.rgb * over.a + under.rgb * under.a * ( 1.0 - over.a ) ) / max( a, 1e-5 ), a );
}
// the share k of the footprint painted over. Plain mix on purpose: bare board counts as black, as it did
// between a canvas's texels, and that dark rim is what keeps the lines looking thin
vec4 blPaint( vec4 c, vec4 paint, float k ) {
	return mix( c, blOver( c, paint ), k );
}
vec4 boardLines() {
	vec2 dx = dFdx( vBoardPx ), dy = dFdy( vBoardPx );
	// never sharper than one overlay pixel: up close an edge is a one pixel ramp
	vec2 foot = max( sqrt( dx * dx + dy * dy ), vec2( 1.0 ) );
	float inside = 0.0;
	for ( int i = 0; i < ${MAX_CLIP}; i ++ ) inside = max( inside, blBox( uBlClip[ i ], foot ) );
	vec4 c = uBlShade * ( 1.0 - inside );
	if ( uBlGrid.a > 0.0 ) {
		vec2 near = floor( vBoardPx / uBlGridCell.x + 0.5 ) * uBlGridCell.x;
		vec2 on = blSpan( near - uBlGridCell.y * 0.5, near + uBlGridCell.y * 0.5, foot );
		// far out several lines share one pixel: their mean
		on = mix( on, vec2( uBlGridCell.y / uBlGridCell.x ), smoothstep( 0.5, 1.0, foot / uBlGridCell.x ) );
		float line = ( on.x + on.y - on.x * on.y ) * inside * blBox( uBlGridArea, foot );
		c = blPaint( c, uBlGrid, line );
	}
	for ( int i = 0; i < ${MAX_STROKES}; i ++ ) {
		if ( uBlColor[ i ].a <= 0.0 ) continue;
		vec4 r = uBlRect[ i ];
		vec3 s = uBlStroke[ i ];
		vec4 hole = vec4( r.xy + s.x, r.zw - s.x );
		float k = blBox( r, foot );
		if ( hole.z > hole.x && hole.w > hole.y ) k -= blBox( hole, foot );
		if ( s.y > 0.0 ) k *= 1.0 - smoothstep( -0.5 * foot.y, 0.5 * foot.y, mod( vBoardPx.y - r.y, s.y + s.z ) - s.y );
		c = blPaint( c, uBlColor[ i ], k );
	}
	return c;
}
`;

/** the line in the fragment shader that draws the layer (map.ts hangs the ripple after it) */
export const BOARD_LINES_CALL = '\tdiffuseColor *= boardLines();';

const NOWHERE = new Vector4(-1e6, -1e6, -1e6, -1e6);
const NOTHING = new Vector4(0, 0, 0, 0);

/** 'rgba(r, g, b, a)' → linear rgb + alpha */
function rgba(css: string): Vector4 {
    const [r, g, b, a = 1] = css.match(/[\d.]+/g)!.map(Number);
    const c = new Color(`rgb(${r}, ${g}, ${b})`);
    return new Vector4(c.r, c.g, c.b, a);
}

function filled<T>(length: number, at: (i: number) => T): T[] {
    return Array.from({ length }, (_, i) => at(i));
}

/**
 * A see-through layer of straight lines and rects over the board, drawn by the shader. It was a
 * canvas of the whole board per layer, 2560 × 2496: 32 MB of graphics memory each.
 */
export function boardLinesMaterial(layer: BoardLayer): MeshBasicMaterial {
    const { grid, shade, strokes = [] } = layer;
    const clip = grid?.clip ?? shade?.clip ?? [];
    if (clip.length > MAX_CLIP || strokes.length > MAX_STROKES) throw new Error('boardLines: too many shapes');
    const uniforms = {
        uBlSize: { value: new Vector2(...layer.size) },
        uBlClip: { value: filled(MAX_CLIP, (i) => (clip[i] ? new Vector4(...clip[i]) : NOWHERE)) },
        uBlShade: { value: shade ? rgba(shade.color) : NOTHING },
        uBlGrid: { value: grid ? rgba(grid.color) : NOTHING },
        uBlGridArea: { value: grid ? new Vector4(...grid.area) : NOWHERE },
        uBlGridCell: { value: new Vector2(grid?.cell ?? 1, grid?.width ?? 0) },
        uBlRect: { value: filled(MAX_STROKES, (i) => (strokes[i] ? new Vector4(...strokes[i].rect) : NOWHERE)) },
        uBlColor: { value: filled(MAX_STROKES, (i) => (strokes[i] ? rgba(strokes[i].color) : NOTHING)) },
        uBlStroke: { value: filled(MAX_STROKES, (i) => new Vector3(strokes[i]?.width ?? 0, ...(strokes[i]?.dash ?? [0, 0]))) },
    };
    const material = new MeshBasicMaterial({ transparent: true, depthWrite: false });
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader =
            'uniform vec2 uBlSize;\nvarying vec2 vBoardPx;\n' +
            shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvBoardPx = vec2( uv.x, 1.0 - uv.y ) * uBlSize;');
        shader.fragmentShader = LINES_GLSL + shader.fragmentShader.replace('#include <map_fragment>', BOARD_LINES_CALL);
    };
    material.customProgramCacheKey = () => 'board-lines';
    return material;
}
