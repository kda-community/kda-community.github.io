// Syncs donations.json: live wallet balances + opt-in donor names.
// Run: node scripts/sync-donations.mjs
// No dependencies — uses global fetch (Node 18+). On any fetch failure the
// committed file is kept as-is; only lastUpdated + fetched values change.

import { readFileSync, writeFileSync } from "node:fs";

const DATA_FILE = "donations.json";
const OPTIN_FILE = "donors-opt-in.json";

const CHAINWEB_RPC = "https://api.chainweb-community.org/chainweb/0.0/mainnet01/chain/0/pact";
const ETH_RPCS = ["https://cloudflare-eth.com", "https://eth.llamarpc.com"];
const PRICE_API = "https://api.coingecko.com/api/v3/simple/price?ids=kadena,ethereum&vs_currencies=usd";

function readJson(file) {
    return JSON.parse(readFileSync(file, "utf8"));
}

async function postJson(url, body) {
    const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    return res.json();
}

async function kdaBalance(account) {
    const rpc = {
        networkId: "mainnet01",
        creationTime: "2026-11-30T12:00:00Z",
        ttl: 28800,
        gas: 2500,
        chainId: "0",
        sender: account,
        caps: [],
        payload: { exec: { code: `(describe-account "${account}")`, data: {} } },
    };
    const json = await postJson(CHAINWEB_RPC, { hl: rpc });
    const amount = json?.results?.[0]?.data?.amount;
    if (typeof amount !== "number") throw new Error("unexpected Chainweb response");
    return amount;
}

async function ethBalance(address) {
    let lastError;
    for (const url of ETH_RPCS) {
        try {
            const json = await postJson(url, { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] });
            const hex = json?.result;
            if (typeof hex !== "string") throw new Error("unexpected eth_getBalance response");
            return parseInt(hex, 16) / 1e18;
        } catch (error) { lastError = error; }
    }
    throw lastError || new Error("no ETH rpc reachable");
}

async function prices() {
    const json = await fetch(PRICE_API).then((r) => r.json());
    return { kda: json.kadena.usd, eth: json.ethereum.usd };
}

function applyOptIns(data, optIn) {
    const entries = Array.isArray(optIn?.optIns) ? optIn.optIns : [];
    for (const donor of data.donors || []) {
        const hay = [donor.address, donor.tx, donor.name].filter(Boolean).join(" ");
        const hit = entries.find((e) => e.matches && hay.includes(e.matches));
        if (hit?.name) donor.name = hit.name;
    }
}

async function main() {
    const data = readJson(DATA_FILE);
    const optIn = readJson(OPTIN_FILE);

    const px = await prices().catch(() => null);
    const usd = (native) => Math.round(native * (px?.kda || 1) * 100) / 100;

    const kdaAccount = data.wallets?.kda?.address || "";
    const ethAddress = data.wallets?.eth?.address || "";

    if (kdaAccount && !kdaAccount.startsWith("k:INSERT")) {
        try { data.wallets.kda.usd = usd(await kdaBalance(kdaAccount)); } catch (e) { console.warn("kda balance:", e.message); }
    }
    if (ethAddress && !ethAddress.startsWith("0xINSERT")) {
        try { data.wallets.eth.usd = Math.round(await ethBalance(ethAddress) * (px?.eth || 3000) * 100) / 100; } catch (e) { console.warn("eth balance:", e.message); }
    }

    const kdaUsd = data.wallets?.kda?.usd || 0;
    const ethUsd = data.wallets?.eth?.usd || 0;
    const daoUsd = data.daoContribution?.status === "approved" ? (data.daoContribution.amountUsd || 0) : 0;
    data.totalRaisedUsd = Math.round(kdaUsd + ethUsd + daoUsd);
    data.lastUpdated = new Date().toISOString();

    applyOptIns(data, optIn);

    // Keep tx history from ballooning; newest first.
    if (Array.isArray(data.donors)) data.donors = data.donors.slice(0, 200);

    writeFileSync(DATA_FILE, JSON.stringify(data, null, 4) + "\n");
    console.log("donations.json updated:", data.totalRaisedUsd);
}

main().catch((error) => { console.error(error); process.exit(1); });