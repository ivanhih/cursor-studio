'use strict';

const { Readable, addAbortSignal } = require('node:stream');
const { net } = require('electron');

function fetchGitHub(input, options) {
  if (options.redirect !== 'manual') return net.fetch(input, options);
  const { signal, ...requestOptions } = options;
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const request = net.request({ ...requestOptions, url: String(input), credentials: 'omit' });
    const abort = () => {
      reject(signal.reason);
      request.abort();
    };
    signal?.addEventListener('abort', abort, { once: true });
    request.once('close', () => signal?.removeEventListener('abort', abort));
    request.once('error', reject);
    // Chromium cancels a manual redirect. Return its destination for validation before opening a new request.
    request.once('redirect', (status, method, location) => {
      resolve(new Response(null, { status, headers: { location } }));
    });
    request.once('response', response => {
      const headers = new Headers();
      for (const [name, values] of Object.entries(response.headers))
        for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value);
      const status = response.statusCode;
      if (status !== 200) {
        response.resume();
        resolve(new Response(null, { status, headers }));
        return;
      }
      response.once('aborted', () => response.destroy(new Error('GitHub 文件下载中断。')));
      resolve(new Response(Readable.toWeb(signal ? addAbortSignal(signal, response) : response), { status, headers }));
    });
    request.end();
  });
}

module.exports = { fetchGitHub };
