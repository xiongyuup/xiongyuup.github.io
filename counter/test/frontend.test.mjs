import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";

const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const source = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const flush = () => new Promise((resolve) => setImmediate(resolve));

function page({ api = "", cached, fetchImpl, storageBlocked = false, legacyCrypto = false }) {
    const nodes = new Map();
    const storage = new Map(cached || []);
    const requests = [];
    const node = (id) => {
        if (!nodes.has(id)) nodes.set(id, {
            textContent: "", innerHTML: "", hidden: false, attrs: {}, handlers: {},
            setAttribute(key, value) { this.attrs[key] = value; },
            addEventListener(key, callback) { this.handlers[key] = callback; }
        });
        return nodes.get(id);
    };
    const context = vm.createContext({
        document: { documentElement: {}, getElementById: node, querySelector: () => null, querySelectorAll: () => [] },
        window: {
            addEventListener() {},
            location: new URL("https://xiongyuup.github.io/?query=1#publications"),
            matchMedia: () => ({ matches: false }), setTimeout, clearTimeout,
            localStorage: {
                getItem(key) { if (storageBlocked) throw new Error("Blocked"); return storage.get(key) || null; },
                setItem(key, value) { if (storageBlocked) throw new Error("Blocked"); storage.set(key, value); }
            }
        },
        crypto: legacyCrypto ? { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) } : webcrypto, URL, Intl, AbortController, AbortSignal, Date,
        fetch: async (url, options) => { requests.push({ url, options }); return fetchImpl(url, options); }
    });
    vm.runInContext(source.replace(/const visitorApi = "[^"]*";/, `const visitorApi = ${JSON.stringify(api)};`), context);
    return { node, requests, storage, context };
}

test("publication counts, author order and roles stay consistent when switching languages", async () => {
    const result = page({ fetchImpl: async () => ({ ok: false }) });
    const papers = Array.from(vm.runInContext("publications", result.context));
    const sorted = papers.slice().sort((a, b) => a.position - b.position);
    await flush();

    assert.equal(new Set(papers.map((paper) => paper.title)).size, papers.length);
    for (const paper of papers) {
        assert.match(paper.authors[paper.position - 1], /^Y\. Xiong(?: et al\.)?$/);
    }
    assert.equal(result.node("heroPaperCount").textContent, papers.length);
    assert.equal(result.node("publicationCount").textContent, `${papers.length} entries`);
    const english = result.node("publicationList").innerHTML;
    assert.match(html, /<ol class="paper-list" id="publicationList">/);
    assert.equal(Array.from(english.matchAll(/<li class="paper">/g)).length, papers.length);
    const titles = Array.from(english.matchAll(/<cite class="paper-title">(?:<a [^>]*>)?([^<]+)/g), (match) => match[1]);
    assert.deepEqual(titles, sorted.map((paper) => paper.enTitle || paper.title));
    assert.match(english, /Co-first author/);
    assert.match(english, /Corresponding author/);

    vm.runInContext('setLanguage("zh")', result.context);
    assert.equal(result.node("publicationCount").textContent, `共 ${papers.length} 项`);
    const chinese = result.node("publicationList").innerHTML;
    assert.match(chinese, /共同第一作者/);
    assert.match(chinese, /通信作者/);
    assert.match(chinese, /除导师外第一作者/);
    assert.match(chinese, /基于 Fourier-MLP/);

    const items = chinese.split("</li>");
    const crossSection = items.find((item) => item.includes("2026354"));
    assert.match(crossSection, /郭景瑞、<strong class="highlight-name">熊玉<\/strong><span class="paper-role">（通信作者）<\/span>、吴自华、朱玥琪/);
    assert.match(crossSection, /《现代雷达》，2026 年 11 月 16 日网络首发/);
    const highOrder = items.find((item) => item.includes("High-Order Convergence for Faceted Particles"));
    assert.match(highOrder, /arXiv:2606\.21063；在审/);
    assert.doesNotMatch(highOrder, /现代雷达/);
});

test("journal metrics show all Q1 categories or one best category without mixing systems", async () => {
    const result = page({ fetchImpl: async () => ({ ok: false }) });
    const getPaper = (title) => result.node("publicationList").innerHTML
        .split("</li>").find((item) => item.includes(title));
    const quartiles = (paper) => Array.from(paper.matchAll(/class="journal-quartile q([1-4])"/g), (match) => match[1]);
    await flush();

    const cpc = getPaper("TransitionMatrices.jl:");
    assert.match(cpc, /IF 3\.9/);
    assert.match(cpc, /Mathematical Physics/);
    assert.deepEqual(quartiles(cpc), ["1"]);
    assert.doesNotMatch(cpc, /Interdisciplinary Applications/);

    const tgrs = getPaper("Simulation of Complex Meteorological Target Echoes");
    assert.match(tgrs, /IF 9\.4/);
    assert.deepEqual(quartiles(tgrs), ["1", "1", "1", "1"]);
    const trs = getPaper("Simulation of Precipitation Echoes From Airborne");
    assert.match(trs, /IF 3\.5/);
    assert.match(trs, /Electrical & Electronic Engineering/);
    assert.deepEqual(quartiles(trs), ["2"]);
    assert.doesNotMatch(trs, /class="journal-category">Remote Sensing/);

    const modernRadar = getPaper("2026354");
    assert.match(modernRadar, /CNKI composite IF 1\.475/);
    assert.deepEqual(quartiles(modernRadar), []);
    assert.match(getPaper("Error-Propagation-Guided"), /JCR IF not verified/);
    assert.doesNotMatch(getPaper("Echo-Image Domain Filtering for Integrated SAR Imaging"), /journal-metrics/);
    assert.doesNotMatch(getPaper("High-Order Convergence for Faceted Particles"), /journal-metrics/);

    vm.runInContext('setLanguage("zh")', result.context);
    assert.match(getPaper("TransitionMatrices.jl:"), /数学物理/);
    assert.match(getPaper("2026354"), /知网复合影响因子 1\.475/);
});

test("owned totals include history once; retries reuse identifiers and language does not recount", async () => {
    let failed = true;
    const result = page({ api: "https://counter.example", fetchImpl: async () => {
        if (failed) throw new Error("Network error");
        return { ok: true, json: async () => ({ uv: 25, pv: 62, includesHistory: true }) };
    } });
    await flush();
    assert.equal(result.node("visitorRetry").hidden, false);
    failed = false;
    await result.node("visitorRetry").handlers.click();
    assert.equal(result.node("visitorUvValue").textContent, "25");
    assert.equal(result.node("visitorPvValue").textContent, "62");
    const visits = result.requests.filter((request) => request.url.endsWith("/visit"));
    assert.equal(visits.length, 2);
    assert.equal(visits[0].options.body, visits[1].options.body);
    assert.equal(visits[1].url, "https://counter.example/visit");
    assert.equal(visits[1].options.headers["Content-Type"], "application/json");
    assert.ok(result.storage.get("homepage-visitor-id:v1"));
    vm.runInContext('setLanguage("zh")', result.context);
    assert.equal(result.requests.filter((request) => request.url.endsWith("/visit")).length, 2);
    assert.equal(result.node("visitorPvValue").textContent, "62");
});

test("current provider still adds history and canonicalizes page URL", async () => {
    const result = page({ fetchImpl: async () => ({ ok: true, json: async () => ({ busuanzi_site_uv: 4, busuanzi_site_pv: 11 }) }) });
    await flush();
    assert.equal(result.node("visitorUvValue").textContent, "23");
    assert.equal(result.node("visitorPvValue").textContent, "56");
    assert.equal(JSON.parse(result.requests[0].options.body).url, "https://xiongyuup.github.io/");
});

test("D1 keeps cached totals on outage and works without browser storage", async () => {
    const api = "https://counter.example";
    const offline = page({ api, cached: [[`visitor-counts:d1:${api}`, JSON.stringify({ uv: 30, pv: 80 })]], fetchImpl: async () => { throw new Error("Offline"); } });
    await flush();
    assert.equal(offline.node("visitorPvValue").textContent, "80");
    assert.equal(offline.node("visitorNote").textContent, "Visit not confirmed · Last recorded totals");
    const blocked = page({ api, storageBlocked: true, fetchImpl: async () => ({ ok: true, json: async () => ({ uv: 31, pv: 81, includesHistory: true }) }) });
    await flush();
    assert.equal(blocked.node("visitorPvValue").textContent, "81");
});

test("D1 falls back to verified same-site backup totals without double-adding history", async () => {
    const api = "https://counter.example";
    const result = page({ api, fetchImpl: async (url) => {
        if (url !== "visitor-totals.json") throw new Error("API blocked");
        return { ok: true, json: async () => ({ uv: 24, pv: 60, api, includesHistory: true, updatedAt: "2026-10-31T08:41:48.536Z" }) };
    } });
    await flush();
    assert.equal(result.node("visitorUvValue").textContent, "24");
    assert.equal(result.node("visitorPvValue").textContent, "60");
    assert.equal(result.node("visitorNote").textContent, "Visit not confirmed · Latest backed-up totals");
    assert.equal(result.node("visitorRetry").hidden, false);
    vm.runInContext('setLanguage("zh")', result.context);
    assert.equal(result.node("visitorNote").textContent, "本次访问未确认 · 最近备份总数");
});

test("older embedded browsers generate valid UUIDs without randomUUID", async () => {
    const result = page({ api: "https://counter.example", legacyCrypto: true, fetchImpl: async () => ({ ok: true, json: async () => ({ uv: 20, pv: 46, includesHistory: true }) }) });
    await flush();
    const ids = JSON.parse(result.requests[0].options.body);
    for (const id of Object.values(ids)) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(result.node("visitorNote").textContent, "This visit recorded");
});

test("D1 rejects wrong-source and lower snapshot totals", async () => {
    for (const snapshot of [
        { uv: 40, pv: 100, api: "https://wrong.example" },
        { uv: 20, pv: 50, api: "https://counter.example" }
    ]) {
        const api = "https://counter.example";
        const result = page({ api, cached: [[`visitor-counts:d1:${api}`, JSON.stringify({ uv: 30, pv: 80 })]], fetchImpl: async (url) => {
            if (url !== "visitor-totals.json") throw new Error("Blocked");
            return { ok: true, json: async () => ({ ...snapshot, includesHistory: true, updatedAt: "2026-10-31T08:41:48.536Z" }) };
        } });
        await flush();
        assert.equal(result.node("visitorUvValue").textContent, "30");
        assert.equal(result.node("visitorPvValue").textContent, "80");
    }
});
