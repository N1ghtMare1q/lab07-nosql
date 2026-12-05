import assert from "node:assert/strict";
import { MongoClient } from "mongodb";

const client = await new MongoClient(process.env.MONGODB_URI).connect();
const db = client.db("blog_system");
const posts = db.collection("posts");
const temporaryTitle = "Перевірка інтеграції Lab07 " + Date.now();
let testId;

async function request(path, {method = "GET", user, body, status = 200} = {}) {
    const headers = {};
    if (user) headers["X-Demo-User"] = user._id;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch("http://127.0.0.1:3000" + path, {method, headers, body: JSON.stringify(body)});
    const data = response.headers.get("content-type")?.includes("json") ? await response.json() : await response.text();
    assert.equal(response.status, status, method + " " + path + " " + JSON.stringify(data).slice(0, 350));
    return data;
}

try {
    const home = await request("/");
    assert.match(home, /Блог практики/);
    assert.ok((await request("/app.js")).includes("loadFeed"));
    const options = await request("/api/options");
    const stats = await request("/api/stats");
    const summary = {users: options.users.length, categories: options.categories.length, ...stats.comments};
    assert.equal(summary.users, 20);
    assert.equal(summary.categories, 10);
    assert.ok(summary.posts >= 50 && summary.total >= 200);
    assert.equal(stats.topAuthors.length, 10);
    assert.equal(stats.popularCategories.length, 10);
    console.log("Statistics", JSON.stringify(summary));

    for (const name of ["users", "categories", "posts"]) {
        await assert.rejects(db.collection(name).insertOne({}), {code: 121});
    }
    const indexes = (await posts.indexes()).map(({name}) => name);
    for (const expected of ["author_date", "category_date", "date_id", "tags_multikey", "title_content_text"]) {
        assert.ok(indexes.includes(expected), expected);
    }
    console.log("Schema validation: 3 rejected invalid documents, 5 application indexes");

    const first = await request("/api/posts?page=1");
    const second = await request("/api/posts?page=2");
    assert.equal(first.items.length, 8);
    assert.equal(second.items.length, 8);
    assert.ok(first.items.every(a => !second.items.some(b => b._id === a._id)));
    const tags = await request("/api/posts?tags=" + encodeURIComponent("mongodb,індекси"));
    assert.ok(tags.total > 0 && tags.items.every(item => ["mongodb", "індекси"].every(tag => item.tags.includes(tag))));
    const text = await request("/api/posts?q=" + encodeURIComponent("Compass"));
    assert.ok(text.items.some(item => item.title.includes("Compass")));
    const combined = await request("/api/posts?q=Compass&tags=mongodb");
    assert.equal(combined.total, 1);
    console.log("Pagination: " + first.total + " posts, " + first.pages + " pages, distinct results; tag matches: " +
        tags.total + "; text and combined search passed");

    const author = options.users.find(user => user.role === "author");
    const reader = options.users.find(user => user.role === "reader");
    const admin = options.users.find(user => user.role === "admin");
    const payload = {title: temporaryTitle, content: "Контрольний текст публікації.", tags: "qa, практика",
        categoryId: options.categories[0]._id};
    await request("/api/posts", {method: "POST", user: reader, body: payload, status: 403});
    const saved = await request("/api/posts", {method: "POST", user: author, body: payload, status: 201});
    testId = saved._id;
    const path = "/api/posts/" + testId;

    const one = await request(path);
    const two = await request(path);
    assert.equal(one.views, 1);
    assert.equal(two.views, 2);
    console.log("Publication: author 201, reader 403; views: " + one.views + " -> " + two.views);

    async function react(value) {
        return request(path + "/reaction", {method: "POST", user: reader, body: {value}});
    }
    assert.deepEqual(await react("like"), {likes: 1, dislikes: 0, selected: "like"});
    assert.deepEqual(await react("like"), {likes: 1, dislikes: 0, selected: "like"});
    assert.deepEqual(await react("dislike"), {likes: 0, dislikes: 1, selected: "dislike"});
    console.log("Reaction: repeated like stayed at 1; switching yielded 0 likes and 1 dislike");

    const comment = await request(path + "/comments", {method: "POST", user: reader,
        body: {text: "Перевірка схвалення."}, status: 201});
    assert.equal(comment.status, "pending");
    assert.equal((await request(path)).comments.length, 0);
    await request("/api/moderation", {user: reader, status: 403});
    assert.ok((await request("/api/moderation", {user: admin})).some(item => item.comment._id === comment._id));

    const commentPath = path + "/comments/" + comment._id;
    await request(commentPath, {method: "PATCH", user: reader, body: {status: "approved"}, status: 403});
    await request(commentPath, {method: "PATCH", user: admin, body: {status: "approved"}});
    assert.deepEqual((await request(path)).comments.map(item => item.status), ["approved"]);
    const reject = await request(path + "/comments", {method: "POST", user: reader,
        body: {text: "Перевірка відхилення."}, status: 201});
    await request(path + "/comments/" + reject._id, {method: "PATCH", user: admin, body: {status: "rejected"}});
    assert.ok((await request("/api/moderation?status=rejected", {user: admin})).some(item => item.comment._id === reject._id));
    assert.equal((await request(path)).comments.length, 1);
    console.log("Moderation: pending hidden, approved visible, rejected hidden; unauthorized actions rejected");
    console.log("All integration checks passed.");
} finally {
    if (testId) await posts.deleteOne({title: temporaryTitle});
    await client.close();
}
