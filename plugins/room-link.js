// Plugin: keeps a lobby reachable when the phone goes to sleep, and makes the guest wait. Changes nothing in the game's code, only its socket to 0.peerjs.com.
(() => {
    const SIGNALING = 'wss://0.peerjs.com';
    const ROOM_PREFIX = 'mechili-room-';
    const RETRY_MS = 1000;
    const RETRY_MAX_MS = 5000;
    const STALE_AFTER_MS = 10000;
    const POLL_MS = 3000;
    const WAIT_MAX_MS = 120000;
    const CONNECTING = 0;
    const OPEN = 1;
    const CLOSED = 3;
    const NativeSocket = window.WebSocket;
    const links = new Set();
    let guestRoom = new URLSearchParams(location.search).get('room')?.trim().toLowerCase() || null;
    let hiddenAt = 0;

    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function messageType(data) {
        try {
            return JSON.parse(data).type;
        } catch {
            return null;
        }
    }

    async function roomIsOpen(name) {
        try {
            const answer = await fetch('backend/matchmaking.php?action=list', { cache: 'no-store' });
            const { rooms } = await answer.json();
            return rooms.some((room) => room.kind === 'lobby' && room.name.trim().toLowerCase() === name && room.peer.startsWith(ROOM_PREFIX));
        } catch {
            return false;
        }
    }

    class RoomLink {
        onopen = null;
        onmessage = null;
        onclose = null;
        #url;
        #socket = null;
        #opened = false;
        #registered = false;
        #ended = false;
        #retryMs = RETRY_MS;
        #timer = 0;
        #waiting = [];

        constructor(url) {
            this.#url = url;
            links.add(this);
            const isHost = new URL(url).searchParams.get('id')?.startsWith(ROOM_PREFIX);
            const awaited = isHost ? null : guestRoom;
            guestRoom = null;
            if (awaited) this.#waitForRoom(awaited);
            else this.#connect();
        }

        // the game stops its heartbeats if it sees the socket closed: a passing cut stays "open"
        get readyState() {
            if (this.#ended) return CLOSED;
            return this.#opened ? OPEN : CONNECTING;
        }

        send(data) {
            if (this.#socket?.readyState === OPEN) this.#socket.send(data);
            else if (messageType(data) !== 'HEARTBEAT') this.#waiting.push(data);
        }

        close() {
            this.#end();
            clearTimeout(this.#timer);
            this.#drop();
        }

        refresh() {
            if (this.#registered && !this.#ended) this.#connect();
        }

        #end() {
            this.#ended = true;
            links.delete(this);
        }

        async #waitForRoom(name) {
            const limit = Date.now() + WAIT_MAX_MS;
            while (!this.#ended && Date.now() < limit && !(await roomIsOpen(name))) await pause(POLL_MS);
            if (!this.#ended) this.#connect();
        }

        #drop() {
            const socket = this.#socket;
            this.#socket = null;
            if (!socket) return;
            socket.onopen = socket.onmessage = socket.onclose = null;
            socket.close();
        }

        #connect() {
            clearTimeout(this.#timer);
            this.#drop();
            const socket = new NativeSocket(this.#url);
            this.#socket = socket;
            socket.onopen = (event) => this.#handleOpen(event);
            socket.onmessage = (event) => this.#handleMessage(event);
            socket.onclose = (event) => this.#handleClose(event);
        }

        #handleOpen(event) {
            if (this.#opened) return;
            this.#opened = true;
            this.onopen?.(event);
        }

        #handleMessage(event) {
            const type = messageType(event.data);
            if (type === 'OPEN') {
                this.#retryMs = RETRY_MS;
                for (const data of this.#waiting.splice(0)) this.#socket.send(data);
                if (this.#registered) return;
                this.#registered = true;
            } else if (type === 'ID-TAKEN' && this.#registered) {
                this.#drop();
                this.#retry();
                return;
            }
            this.onmessage?.(event);
        }

        #handleClose(event) {
            this.#socket = null;
            if (this.#registered) return this.#retry();
            this.#end();
            this.onclose?.(event);
        }

        #retry() {
            clearTimeout(this.#timer);
            this.#timer = setTimeout(() => this.#connect(), this.#retryMs);
            this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MAX_MS);
        }
    }

    function refreshAll() {
        for (const link of links) link.refresh();
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') hiddenAt = Date.now();
        else if (hiddenAt && Date.now() - hiddenAt > STALE_AFTER_MS) refreshAll();
    });
    window.addEventListener('online', refreshAll);

    window.WebSocket = new Proxy(NativeSocket, {
        construct(target, args) {
            const url = String(args[0]);
            return url.startsWith(SIGNALING) ? new RoomLink(url) : Reflect.construct(target, args);
        },
    });
})();
