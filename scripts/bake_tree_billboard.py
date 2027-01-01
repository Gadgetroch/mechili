#!/usr/bin/env python3
"""
Bake the forest's picture cards (Medium) from its solid trees (High, Ultra), so both show the
same forest: 4 kinds x spring, summer, autumn, snow into assets/textures/scenery/billboard-*.png.

From the repo root, after `npm install` (needs Blender and node):

  blender --background --factory-startup --python scripts/bake_tree_billboard.py

The meshes and leaf colours are read from src/game/forestTrees.ts, the leaves from
forest-tufts.webp, and each picture is coloured like the solid tree's shader. They are seen from a
little above, as in the game: straight from the side a pine shows only the edges of its flat boughs.
"""

import json
import os
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
TEXTURES = ROOT / "assets/textures/scenery"

SIZE = 512
OVERSAMPLE = 4
# the card is this much wider than high (see crossGeometry in forestCards.ts)
CARD_ASPECT = 1.05
# how far from above the tree is looked at (degrees); steeper, and the front boughs hang below the foot
PITCH = 25
# the game's alpha test is 0.4; seen small it thickens the leaves by about a quarter
ALPHA_CUT = 0.32
# the snow picture replaces the instance's brightness, so it carries the mean one itself
SNOW_BRIGHT = 1.5

KINDS = {"oak": "oak", "pine": "pine", "bushRound": "bush-round", "bushTall": "bush-tall"}
SEASONS = {"spring": "-spring", "summer": "", "autumn": "-autumn", "snow": "-snow"}

# the earlier pictures' mean brightness (alpha weighted, 0-255) and file size: never above
LIMITS = {
    "oak-spring": (37.6, 165509), "oak": (34.5, 165938), "oak-autumn": (28.4, 170663), "oak-snow": (166.1, 208286),
    "pine-spring": (35.1, 117003), "pine": (33.4, 118406), "pine-autumn": (30.8, 116452), "pine-snow": (176.0, 146191),
    "bush-round-spring": (56.1, 216547), "bush-round": (51.2, 219798), "bush-round-autumn": (42.9, 232598), "bush-round-snow": (175.0, 247510),
    "bush-tall-spring": (52.8, 123687), "bush-tall": (47.5, 123563), "bush-tall-autumn": (38.3, 132380), "bush-tall-snow": (172.8, 159149),
}

# forestTrees.ts runs in node with the rest of the game stubbed out
EXPORT = """
import { createRequire } from 'node:module';
const { createServer } = await import(createRequire(process.cwd() + '/package.json').resolve('vite'));
const stub = 'export const assetUrl = () => "", summerDryUniform = {}, TRANSITION_TAU = 1, attachWindSway = () => {};';
const server = await createServer({ configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true }, plugins: [{
    name: 'stubs', enforce: 'pre',
    resolveId: (id, from) => (from?.endsWith('forestTrees.ts') && id.startsWith('./') ? '\\0stub' : null),
    load: (id) => (id === '\\0stub' ? stub : null),
}] });
const forest = await server.ssrLoadModule('/src/game/forestTrees.ts');
const { Texture } = await server.ssrLoadModule('three');
const out = { gain: Number(forest.SHEET_GAIN), kinds: {} };
for (const [kind, height] of Object.entries(forest.FOREST_HEIGHTS)) {
    const geometry = forest.makeForestTree(kind, height, new Texture()).geometry;
    const read = (name) => Array.from(geometry.attributes[name].array);
    out.kinds[kind] = { height, leaf: forest.LEAF[kind], position: read('position'), normal: read('normal'), shade: read('leafShade'), uv: read('uv') };
}
process.stdout.write(JSON.stringify(out));
await server.close();
"""


def smoothstep(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def colours(tree, season, gain):
    """linear colour per vertex, as VERTEX_COLOUR in forestTrees.ts (tree at the origin)"""
    position = np.array(tree["position"]).reshape(-1, 3)
    normal = np.array(tree["normal"]).reshape(-1, 3)
    shade = np.array(tree["shade"]).reshape(-1, 2)
    facing = normal / np.linalg.norm(normal, axis=1, keepdims=True)
    sun = np.maximum(facing @ [-0.32, 0.72, 0.62], 0)[:, None]
    sky = (facing[:, 1] * 0.5 + 0.5)[:, None]
    light = np.array([0.32, 0.37, 0.4]) * (1 - sky) + np.array([0.72, 0.82, 0.98]) * sky + np.array([1.4, 1.28, 0.98]) * sun
    leaf = tree["leaf"]["autumn" if season == "snow" else season]
    albedo = np.where(shade[:, 1:] > 0.5, [0.048, 0.033, 0.022], leaf)
    colour = albedo * shade[:, :1] * light
    if season == "snow":
        grain = np.modf(np.sin(position[:, [0, 2]] @ [12.9898, 78.233]) * 43758.5453)[0] % 1
        white = np.array([0.5, 0.565, 0.63]) * (0.45 + 0.33 * light[:, 1:2])
        # (more than on the solid tree: a front view shows its sides, not the white tops)
        cover = (smoothstep(-0.15, 0.6, facing[:, 1] + grain * 0.65) * 0.92)[:, None]
        colour = (colour * (1 - cover) + white * cover) * SNOW_BRIGHT
    return colour * gain


def edge_on(tree):
    """per vertex: a tuft seen edge-on thins out and goes (see KEEP_COVER)"""
    corners = np.array(tree["position"]).reshape(-1, 3, 3)
    face = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    pitch = np.radians(PITCH)
    seen = np.abs(face[:, 1] * np.sin(pitch) + face[:, 2] * np.cos(pitch)) / np.maximum(np.linalg.norm(face, axis=1), 1e-12)
    # bark and the plain cores (all corners on one texel) stay
    uv = np.array(tree["uv"]).reshape(-1, 3, 2)
    leafy = (np.array(tree["shade"]).reshape(-1, 3, 2)[:, 0, 1] < 0.5) & (np.ptp(uv, axis=1).sum(axis=1) > 1e-6)
    return np.repeat(np.where(leafy, smoothstep(0.22, 0.62, seen), 1.0), 3)


def linear_sheet():
    """the leaf sheet in linear light, so the bake does not hang on Blender's colour management"""
    stored = bpy.data.images.load(str(TEXTURES / "forest-tufts.webp"))
    stored.colorspace_settings.is_data = True
    pixels = np.empty(len(stored.pixels), dtype=np.float32)
    stored.pixels.foreach_get(pixels)
    pixels = pixels.reshape(-1, 4)
    pixels[:, :3] = to_linear(pixels[:, :3])
    sheet = bpy.data.images.new("linear-sheet", *stored.size, alpha=True, float_buffer=True, is_data=True)
    sheet.alpha_mode = "CHANNEL_PACKED"
    sheet.pixels.foreach_set(pixels.ravel())
    return sheet


def material(sheet):
    mat = bpy.data.materials.new("card")
    mat.use_nodes = True
    nodes, link = mat.node_tree.nodes, mat.node_tree.links.new
    nodes.clear()
    texture = nodes.new("ShaderNodeTexImage")
    texture.image = sheet
    tint = nodes.new("ShaderNodeAttribute")
    tint.attribute_name = "tint"
    fade = nodes.new("ShaderNodeAttribute")
    fade.attribute_name = "fade"
    colour = nodes.new("ShaderNodeVectorMath")
    colour.operation = "MULTIPLY"
    link(texture.outputs["Color"], colour.inputs[0])
    link(tint.outputs["Color"], colour.inputs[1])
    alpha = nodes.new("ShaderNodeMath")
    alpha.operation = "MULTIPLY"
    link(texture.outputs["Alpha"], alpha.inputs[0])
    link(fade.outputs["Fac"], alpha.inputs[1])
    cut = nodes.new("ShaderNodeMath")
    cut.operation = "GREATER_THAN"
    cut.inputs[1].default_value = ALPHA_CUT
    link(alpha.outputs[0], cut.inputs[0])
    emission = nodes.new("ShaderNodeEmission")
    link(colour.outputs[0], emission.inputs["Color"])
    mix = nodes.new("ShaderNodeMixShader")
    link(cut.outputs[0], mix.inputs[0])
    link(nodes.new("ShaderNodeBsdfTransparent").outputs[0], mix.inputs[1])
    link(emission.outputs[0], mix.inputs[2])
    link(mix.outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs["Surface"])
    return mat


def studio(height):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    camera = bpy.data.cameras.new("front")
    camera.type = "ORTHO"
    camera.ortho_scale = height
    eye = bpy.data.objects.new("front", camera)
    eye.location = (0, -10 * height, height / 2)
    eye.rotation_euler = (np.pi / 2, 0, 0)
    scene.collection.objects.link(eye)
    scene.camera = eye
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.transparent_max_bounces = 1024
    scene.cycles.filter_width = 0.01
    scene.render.dither_intensity = 0
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = SIZE * OVERSAMPLE
    # EXR keeps the linear light as rendered, whatever the view settings
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "32"
    return scene


def plant(scene, tree):
    position = np.array(tree["position"]).reshape(-1, 3)
    # three's (x, y up, z front) to Blender's, squeezed into the square render. The card stands upright and the
    # game foreshortens it again, so what lies in front is moved down, not the whole tree tilted: foot and top stay
    x, y, z = position.T
    pitch = np.radians(PITCH)
    points = np.stack([x / CARD_ASPECT, -(z * np.cos(pitch) + y * np.sin(pitch)), y - z * np.tan(pitch)], axis=1)
    mesh = bpy.data.meshes.new("tree")
    mesh.from_pydata(points.tolist(), [], np.arange(len(points)).reshape(-1, 3).tolist())
    uv = mesh.uv_layers.new()
    uv.data.foreach_set("uv", np.array(tree["uv"], dtype=np.float32))
    mesh.attributes.new("fade", "FLOAT", "POINT").data.foreach_set("value", edge_on(tree).astype(np.float32))
    mesh.attributes.new("tint", "FLOAT_COLOR", "POINT")
    scene.collection.objects.link(bpy.data.objects.new("tree", mesh))
    return mesh


def to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def to_srgb(c):
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.maximum(c, 0) ** (1 / 2.4) - 0.055)


def render(scene):
    with tempfile.TemporaryDirectory() as folder:
        scene.render.filepath = os.path.join(folder, "card.exr")
        bpy.ops.render.render(write_still=True)
        image = bpy.data.images.load(scene.render.filepath)
        pixels = np.empty(len(image.pixels), dtype=np.float32)
        image.pixels.foreach_get(pixels)
        bpy.data.images.remove(image)
    big = pixels.reshape(SIZE * OVERSAMPLE, SIZE * OVERSAMPLE, 4)[::-1]
    # average down in linear light; EXR colours are already weighted by coverage
    blocks = lambda a: a.reshape(SIZE, OVERSAMPLE, SIZE, OVERSAMPLE, -1).mean(axis=(1, 3))
    alpha = blocks(big[..., 3:])
    colour = blocks(big[..., :3]) / np.maximum(alpha, 1e-6)
    return colour, alpha


def bleed(colour, alpha):
    """colour carried under the transparent pixels (no fringe when filtered), from ever coarser averages"""
    levels = [(colour * alpha, alpha)]
    while levels[-1][1].shape[0] > 1:
        half = levels[-1][1].shape[0] // 2
        levels.append(tuple(a.reshape(half, 2, half, 2, -1).sum(axis=(1, 3)) for a in levels[-1]))
    fill = levels[-1][0] / np.maximum(levels[-1][1], 1e-6)
    for weighted, weight in reversed(levels[:-1]):
        fill = np.where(weight > 0, weighted / np.maximum(weight, 1e-6), fill.repeat(2, axis=0).repeat(2, axis=1))
    return fill


def luma(rgba):
    return float((rgba[..., :3] @ [0.2126, 0.7152, 0.0722] * rgba[..., 3]).sum() / rgba[..., 3].sum())


def png(rgba):
    """RGBA bytes to a PNG, each row filtered the way that compresses best"""
    size = len(rgba)
    rows = rgba.reshape(size, -1).astype(np.int16)
    left = np.zeros_like(rows)
    left[:, 4:] = rows[:, :-4]
    up = np.zeros_like(rows)
    up[1:] = rows[:-1]
    corner = np.zeros_like(rows)
    corner[1:, 4:] = rows[:-1, :-4]
    base = left + up - corner
    near_left, near_up, near_corner = abs(base - left), abs(base - up), abs(base - corner)
    paeth = np.where((near_left <= near_up) & (near_left <= near_corner), left, np.where(near_up <= near_corner, up, corner))
    filtered = np.stack([(rows - guess).astype(np.uint8) for guess in (0 * rows, left, up, (left + up) // 2, paeth)])
    best = np.abs(filtered.astype(np.int8).astype(np.int32)).sum(axis=2).argmin(axis=0)
    data = b"".join(bytes([kind]) + filtered[kind, y].tobytes() for y, kind in enumerate(best))
    chunk = lambda name, body: struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))
    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(data, 9)) + chunk(b"IEND", b"")


def write(name, colour, alpha):
    brightest, heaviest = LIMITS[name]
    full = bleed(colour, alpha)
    coverage = np.round(alpha * 255)
    dim = 1.0
    while True:
        rgba = np.concatenate([np.round(to_srgb(full * dim) * 255).clip(0, 255), coverage], axis=2)
        if luma(rgba) <= brightest:
            break
        dim *= 0.98
    # coarser steps until the file is no heavier than the picture it replaces
    for step in range(1, 33):
        data = png((np.round(rgba / step) * step).clip(0, 255).astype(np.uint8))
        if len(data) <= heaviest:
            break
    (TEXTURES / f"billboard-{name}.png").write_bytes(data)
    if name.startswith("pine"):
        # low's: 2 x 2 pixels to one, weighted by coverage
        half = lambda a: a.reshape(SIZE // 2, 2, SIZE // 2, 2, -1).mean(axis=(1, 3))
        cover = half(alpha)
        small = half(full * alpha) / np.maximum(cover, 1e-6)
        small = np.where(cover > 0, small, half(full))
        small = np.concatenate([np.round(to_srgb(small * dim) * 255).clip(0, 255), np.round(cover * 255)], axis=2)
        (TEXTURES / f"billboard-{name}-small.png").write_bytes(png((np.round(small / step) * step).clip(0, 255).astype(np.uint8)))
    print(f"[billboard] {name}: luma {luma(rgba):.1f}/{brightest} dim {dim:.2f} {len(data)}/{heaviest} bytes, step {step}")


def main():
    exported = subprocess.run(["node", "--input-type=module", "-e", EXPORT], cwd=ROOT, capture_output=True, text=True, check=True)
    forest = json.loads(exported.stdout[exported.stdout.index('{"gain"'):])
    for kind, tree in forest["kinds"].items():
        scene = studio(tree["height"])
        mesh = plant(scene, tree)
        mesh.materials.append(material(linear_sheet()))
        for season, suffix in SEASONS.items():
            tint = np.ones((len(mesh.vertices), 4), dtype=np.float32)
            tint[:, :3] = colours(tree, season, forest["gain"])
            mesh.attributes["tint"].data.foreach_set("color", tint.ravel())
            mesh.update()
            write(KINDS[kind] + suffix, *render(scene))


main()
