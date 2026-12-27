// three.js recomputes the place of about 1,450 scene objects at each frame; an object that did not move, under a parent that did not move, keeps its own.
(() => {
    // updateMatrixWorld and updateWorldMatrix are copied from this revision: any other one keeps its own
    const REVISION = '185';
    const NUMBERS = 10;

    /** What an object's place was computed from; "turn" changes each time its world place is redone. */
    const memoryOf = (one) => (one.melodanCalm ??= { values: new Float64Array(NUMBERS).fill(NaN), parent: null, parentTurn: -1, turn: 0 });

    /** A parent placed by hand by the game can move without saying so: its children are always redone. */
    const isTold = (parent) => parent.matrixAutoUpdate && parent.matrixWorldAutoUpdate;

    function isStill(one, memory) {
        const { values } = memory;
        const { position, quaternion, scale, parent } = one;
        return one.pivot === null && memory.parent === parent && (parent === null || (isTold(parent) && memory.parentTurn === memoryOf(parent).turn))
            && values[0] === position.x && values[1] === position.y && values[2] === position.z
            && values[3] === quaternion.x && values[4] === quaternion.y && values[5] === quaternion.z && values[6] === quaternion.w
            && values[7] === scale.x && values[8] === scale.y && values[9] === scale.z;
    }

    function remember(one, memory) {
        const { values } = memory;
        const { position, quaternion, scale, parent } = one;
        memory.parent = parent;
        memory.parentTurn = parent === null ? -1 : memoryOf(parent).turn;
        values[0] = position.x; values[1] = position.y; values[2] = position.z;
        values[3] = quaternion.x; values[4] = quaternion.y; values[5] = quaternion.z; values[6] = quaternion.w;
        values[7] = scale.x; values[8] = scale.y; values[9] = scale.z;
    }

    /** Redoes the world place if needed; true when the children must follow. */
    function place(one, force) {
        if (one.matrixAutoUpdate) {
            const memory = memoryOf(one);
            if (!isStill(one, memory)) {
                one.updateMatrix();
                remember(one, memory);
            }
        }
        if (!one.matrixWorldNeedsUpdate && !force) return false;
        if (one.matrixWorldAutoUpdate === true) {
            if (one.parent === null) one.matrixWorld.copy(one.matrix);
            else one.matrixWorld.multiplyMatrices(one.parent.matrixWorld, one.matrix);
        }
        memoryOf(one).turn += 1;
        one.matrixWorldNeedsUpdate = false;
        return true;
    }

    function calm(shape) {
        shape.updateMatrixWorld = function (force) {
            const moved = place(this, force);
            const { children } = this;
            for (let i = 0; i < children.length; i++) children[i].updateMatrixWorld(moved);
        };
        shape.updateWorldMatrix = function (updateParents, updateChildren, force = false) {
            const { parent, children } = this;
            if (updateParents === true && parent !== null) parent.updateWorldMatrix(true, false);
            const moved = place(this, force);
            if (updateChildren !== true) return;
            for (let i = 0; i < children.length; i++) children[i].updateWorldMatrix(false, true, moved);
        };
    }

    function shapeOf(scene) {
        let shape = scene;
        while (shape && !Object.hasOwn(shape, 'updateWorldMatrix')) shape = Object.getPrototypeOf(shape);
        return shape;
    }

    let done = false;
    window.addEventListener('mechili:match', ({ detail: { game } }) => {
        const shape = done ? null : shapeOf(game.scene);
        if (window.__THREE__ !== REVISION || !shape || !Object.hasOwn(shape, 'updateMatrixWorld')) return;
        done = true;
        calm(shape);
    });
})();
