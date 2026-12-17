"use strict";


// Main chat and threads can scroll independently. Capture a fresh anchor
// per batch: Discord may recycle rows or prepend history between scans.
class ChatViewport {
    constructor(element, env, resume) {
        this.element = element;
        this.env = env;
        this.history = this.distance() > 150;
        this.rows = new Map();
        this.onScroll = () => {
            const ours = this.adjustedTop != null && Math.abs(element.scrollTop - this.adjustedTop) < 1;
            this.adjustedTop = null;
            const gap = this.distance();
            this.history = gap > (this.history ? 60 : 150);
            if (ours) return;
            this.stopWatching();
            const paused = this.paused;
            this.cancelTimer();
            if (this.history) {
                this.timer = env.setTimeout(() => {this.timer = null; resume();}, 350);
            } else if (paused) resume();
        };
        element.addEventListener("scroll", this.onScroll, {passive: true});
    }

    distance() {
        const el = this.element;
        return el.scrollHeight - el.clientHeight - el.scrollTop;
    }

    get paused() {return this.timer != null;}

    cancelTimer() {
        if (this.paused) this.env.clearTimeout(this.timer);
        this.timer = null;
    }

    dispose() {
        this.stopWatching();
        this.cancelTimer();
        this.element.removeEventListener("scroll", this.onScroll);
    }

    stopWatching() {
        this.observer?.disconnect();
        this.observer = null;
        this.restoreAnchoring?.();
        this.restoreAnchoring = null;
        if (this.commitTimer != null) this.env.clearTimeout(this.commitTimer);
        this.commitTimer = null;
    }

    paint(batch, write) {
        const el = this.element;
        if (el.isConnected === false) return;
        this.stopWatching();
        const follow = !this.history && this.distance() <= 2;
        let anchor, top, best = Infinity;
        if (this.history && !this.paused) {
            const bounds = el.getBoundingClientRect();
            const line = bounds.top + el.clientHeight * 0.3;
            for (const [row, id] of this.rows) {
                if (!row.isConnected || row.id !== id || !el.contains(row)) continue;
                const rect = row.getBoundingClientRect();
                if (rect.bottom <= bounds.top || rect.top >= bounds.bottom || rect.bottom <= rect.top) continue;
                const distance = Math.max(rect.top - line, line - rect.bottom, 0);
                if (distance < best) {best = distance; anchor = row; top = rect.top;}
            }
        }
        if (!anchor && !follow) return write();
        const previous = el.scrollTop;
        const compensate = () => {
            // Only correct residual motion after native scroll anchoring.
            let delta = 0;
            if (follow) delta = this.distance();
            else if (anchor.isConnected && anchor.id === this.rows.get(anchor) && el.contains(anchor))
                delta = anchor.getBoundingClientRect().top - top;
            if (Math.abs(delta) >= 1) el.scrollTop += delta;
            if (el.scrollTop !== previous) this.adjustedTop = el.scrollTop;
        };
        // createRoot().render() may otherwise commit after the measurement.
        const flush = typeof BdApi !== "undefined" && BdApi.ReactDOM?.flushSync;
        if (flush) flush(write);
        else write();
        compensate();
        const Observer = (this.env.window || this.env).MutationObserver;
        if (!flush && Observer) {
            const pending = batch.map(([entry]) => entry.output?.querySelector?.("[data-lt-markdown-engine]"))
                .filter(node => node && !node.hasChildNodes());
            if (!pending.length) return;
            // A deferred Markdown commit can move Chromium's own anchor before
            // its scroll event arrives. Use just one anchor until these roots
            // commit, then restore the host style even on cancellation.
            const oldAnchor = el.style.overflowAnchor;
            el.style.overflowAnchor = "none";
            this.restoreAnchoring = () => {
                if (el.style.overflowAnchor === "none") el.style.overflowAnchor = oldAnchor;
            };
            let position = el.scrollTop;
            this.observer = new Observer(() => {
                if (el.scrollTop !== position || !el.isConnected) return this.stopWatching();
                compensate();
                position = el.scrollTop;
                if (pending.every(node => node.hasChildNodes())) this.stopWatching();
            });
            for (const node of pending) this.observer.observe(node, {childList: true});
            this.commitTimer = this.env.setTimeout(() => this.stopWatching(), 250);
        }
    }
}

module.exports = {ChatViewport};
