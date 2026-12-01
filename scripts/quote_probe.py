#!/usr/bin/env python3
"""匿名行情取证；每源最多 30 次、请求间至少 1 秒，遇 429 停止该源。"""
import datetime as dt
import http.client
import json
import pathlib
import time
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

TZ = ZoneInfo('Asia/Shanghai')
OUT = pathlib.Path('docs/design/contracts/samples') / ('probe-' + dt.datetime.now(TZ).strftime('%Y%m%d-%H%M%S'))
counts = {}
blocked = set()
last = 0.0


def request(vendor, name, url, body=None, headers=None):
    global last
    if vendor in blocked or counts.get(vendor, 0) >= 30:
        return
    time.sleep(max(0, 1.05 - (time.monotonic() - last)))
    last = time.monotonic()
    counts[vendor] = counts.get(vendor, 0) + 1
    now = dt.datetime.now(TZ).isoformat(timespec='milliseconds')
    parsed = urlsplit(url)
    if parsed.scheme != 'https' or parsed.hostname not in {'push2.eastmoney.com', 'qt.gtimg.cn', 'proxy.finance.qq.com', 'dq.10jqka.com.cn'}:
        raise ValueError('不允许的地址')
    conn = http.client.HTTPSConnection(parsed.hostname, timeout=12)
    try:
        conn.request('POST' if body else 'GET', parsed.path + ('?' + parsed.query if parsed.query else ''), body=body, headers=headers or {})
        response = conn.getresponse()
        raw = response.read()
        charset = 'gb18030' if vendor == 'tencent' and name == 'tencent-quote' else 'utf-8'
        result = {'request_time': now, 'http_status': response.status,
                  'headers': {k: v for k, v in response.getheaders() if k.lower() in ('content-type', 'retry-after', 'date')},
                  'body': raw.decode(charset, errors='replace')}
        save(name, result)
        if response.status == 429:
            blocked.add(vendor)
        return result
    except (TimeoutError, OSError, http.client.HTTPException) as exc:
        save(name, {'request_time': now, 'error': str(exc)})
    finally:
        conn.close()


def save(name, result):
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / (name + '.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(name, result.get('http_status', result.get('error')), result.get('request_time', ''), flush=True)


def main():
    fields = 'f12,f13,f14,f2,f3,f124'
    base = 'https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&fields=' + fields + '&secids='
    request('eastmoney', 'eastmoney-quote', base + '1.600000,0.300750')
    request('tencent', 'tencent-quote', 'https://qt.gtimg.cn/q=sh600000,sz' + '300750')
    request('10jqka', '10jqka-distribution', 'https://dq.10jqka.com.cn/fuyao/up_down_distribution/distribution/v2/realtime?type=all', headers={'Referer': 'https://www.10jqka.com.cn/'})
    clist = request('eastmoney', 'eastmoney-clist', 'https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz=200&po=1&np=1&fltt=2&fid=f3&fs=m:0%2Bt:6,m:1%2Bt:2&fields=f12,f13,f2')
    if clist and clist.get('http_status') == 200:
        rows = json.loads(clist['body']).get('data', {}).get('diff', [])
        valid = [row for row in rows if row.get('f13') in (0, 1) and isinstance(row.get('f2'), (int, float)) and row['f2'] > 0 and len(str(row.get('f12', ''))) == 6]
        ids = [f"{row['f13']}.{row['f12']}" for row in valid]
        if len(ids) >= 90 and len(set(ids[:81])) == 81 and {r['f13'] for r in valid[:81]} == {0, 1}:
            save('eastmoney-81-input', {'secids': ids[:81], 'eligible_count': len(ids)})
            request('eastmoney', 'eastmoney-81-valid', base + ','.join(ids[:81]))
        else:
            print('有效代码不足或不含沪深两市，停止批量请求', flush=True)
    batch = [{'stockCode': f'sh{n:06d}', 'needWidth': 100, 'stockType': 'GP-A', 'app': 'wzq_h5'} for n in range(600000, 600051)]
    for size in (20, 21, 51):
        request('tencent', f'tencent-bath-{size}', 'https://proxy.finance.qq.com/cgi/cgi-bin/generalminute/mini/bath?app=mini_h5', json.dumps({'bathReq': batch[:size]}).encode(), {'Content-Type': 'application/json'})
    print('请求计数', counts)


if __name__ == '__main__':
    main()
