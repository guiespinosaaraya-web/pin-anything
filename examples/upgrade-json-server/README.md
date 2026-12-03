# Example: upgrading json-server from 0.17 to 1.0

[json-server](https://github.com/typicode/json-server) serves a REST API from a JSON file. Many front-end projects run it with `npx json-server db.json`, and `npx` without a version now gets 1.0, whose `latest` tag is a beta.

This folder is a small blog API on json-server 0.17.4. `pin.yaml` lists 14 requests that a front end would send: lists, pages, sorting, filters, search, related records, and writes. `.pin/` holds what 0.17.4 answers.

```bash
npm install
npx pin-anything check        # 14 unchanged
npm install json-server@latest
npx pin-anything check        # 14 changed
```

Every request still answers with the same status code, so a smoke test that checks for `200 OK` passes. Here is what `pin check` shows instead (output from 1.0.0-beta.15, shortened):

```
changed  all 14 changed cases: 8 shared changes
  - headers.access-control-allow-credentials: "true"
  + headers.access-control-allow-origin: "*"
  ~ headers.content-type: "application/json; charset=utf-8" → "application/json"
  ...
changed  api/page-1: 13 changes (8 shared)
  - headers.x-total-count: "3"
  ~ body: [{"authorId":1,"id":1,"title":"Hello json-server","views":100},{"authorId":2,"i… → {"first":1,"prev":null,"next":null,"last":1,"pages":1,"items":0,"data":[]}
changed  api/sort-by-views: 12 changes (8 shared)
  - body[id=2]: {"authorId":2,"id":2,"title":"Pagination tips","views":250}
  - body[id=1]: {"authorId":1,"id":1,"title":"Hello json-server","views":100}
  - body[id=3]: {"authorId":1,"id":3,"title":"Sorting and filtering","views":40}
changed  api/post-with-comments: 12 changes (8 shared)
  - body.comments[id=1]: {"body":"Nice","id":1,"postId":1}
  - body.comments[id=2]: {"body":"Thanks","id":2,"postId":1}
  ~ body.id: 1 → "1"
changed  api/create-post: 12 changes (8 shared)
  - headers.location: "http://localhost:<port>/posts/4"
  ~ body.id: 4 → "OuqHeaDZorE"
```

What changed, case by case:

| Request | 0.17.4 | 1.0.0-beta.15 |
| --- | --- | --- |
| `GET /posts/1` | `"id": 1` | `"id": "1"`: every id is now a string, so `post.id === 1` is false |
| `GET /posts?_page=1&_limit=2` | 2 posts and an `X-Total-Count` header | `200` with `"data": []`: `_limit` is now `_per_page`, and the response is wrapped |
| `GET /posts?_sort=views&_order=desc` | 3 posts, most viewed first | `200` with `[]`: `_order` is read as a filter on a field named `_order` |
| `GET /posts?title_like=json` | 1 post | `200` with `[]` |
| `GET /posts?q=tips` | 1 post (full-text search) | `200` with `[]` |
| `GET /posts/1?_embed=comments` | 2 comments | `"comments": []`: the comments' `postId` is still the number `1`, and the post's id is now `"1"` |
| `GET /posts/1?_expand=author` | the post with its author | the post alone |
| `POST /posts` | `"id": 4` and a `Location` header | a random id like `"OuqHeaDZorE"`, no `Location` |
| `DELETE /posts/3` | `{}` | the deleted post |
| every response | `Access-Control-Allow-Credentials: true` | `Access-Control-Allow-Origin: *` and no credentials header: a browser on another origin can no longer send requests with cookies |

Most of these are documented changes of a major version. The point is that you find all of them in one run, before your users do, instead of one bug report at a time.
