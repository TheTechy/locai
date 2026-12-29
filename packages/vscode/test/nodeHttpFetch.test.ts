import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import { nodeHttpFetch } from '../src/nodeHttpFetch';

const servers: http.Server[] = [];
after(() => {
	for (const server of servers) {
		server.closeAllConnections();
		server.close();
	}
});

/** Starts a server on this computer; returns its address. */
async function serve(handler: http.RequestListener): Promise<string> {
	const server = http.createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('sends the request and returns the reply, whatever its status', async () => {
	const url = await serve((req, res) => {
		let body = '';
		req.on('data', (chunk) => (body += chunk));
		req.on('end', () => {
			res.writeHead(503, { 'x-test': 'yes' });
			res.end(`${req.method} ${req.url} ${req.headers['content-type']} ${body}`);
		});
	});

	const res = await nodeHttpFetch(1000)(`${url}/a?b=c`, {
		method: 'POST',
		headers: { 'Content-Type': 'text/plain' },
		body: 'naïve',
	});

	assert.equal(res.status, 503);
	assert.equal(res.headers.get('x-test'), 'yes');
	assert.equal(await res.text(), 'POST /a?b=c text/plain naïve');
});

test('waits for a server that has connected but is slow to reply', { timeout: 5000 }, async () => {
	const url = await serve((_req, res) => setTimeout(() => res.end('loaded'), 400));
	const fetch = nodeHttpFetch(100);

	assert.equal(await (await fetch(url)).text(), 'loaded');
	assert.equal(await (await fetch(url)).text(), 'loaded', 'also when the connection is reused');
});

test('gives up on a computer that never answers', { timeout: 5000 }, async () => {
	// 192.0.2.1 is reserved for examples, so nothing is there. With no network it fails at once.
	await assert.rejects(nodeHttpFetch(200)('http://192.0.2.1:8080/'), /Could not connect|UNREACH|ENETDOWN/);
});

test('a refused connection fails with the reason', async () => {
	const url = await serve(() => {});
	const server = servers.pop()!;
	await new Promise((resolve) => server.close(resolve));

	await assert.rejects(nodeHttpFetch(1000)(url), /ECONNREFUSED/);
});

test('cancelling stops the request, both before and during the reply', { timeout: 5000 }, async () => {
	const waiting = new AbortController();
	const silent = await serve(() => setTimeout(() => waiting.abort(), 20));
	await assert.rejects(nodeHttpFetch(1000)(silent, { signal: waiting.signal }), /aborted/);

	const reading = new AbortController();
	const endless = await serve((_req, res) => res.write('start'));
	const res = await nodeHttpFetch(1000)(endless, { signal: reading.signal });
	const text = res.text();
	reading.abort();
	await assert.rejects(text);
});
