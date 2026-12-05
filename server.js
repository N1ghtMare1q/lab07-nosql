import express from "express";
import { fileURLToPath } from "node:url";
import { ObjectId } from "mongodb";
import { openDatabase } from "./database.js";

const { client, db } = await openDatabase();
const posts = db.collection("posts");
const users = db.collection("users");
const categories = db.collection("categories");
const app = express();
app.disable("x-powered-by");

function problem(status, message) {
    throw Object.assign(new Error(message), { status });
}

function objectId(value) {
    if (typeof value !== "string" || !/^[a-f0-9]{24}$/i.test(value)) {
        problem(400, "Некоректний ідентифікатор.");
    }
    return new ObjectId(value);
}

function field(value, name, max, required = true) {
    if (value === undefined && !required) return "";
    if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) {
        problem(400, name + " має містити " + (required ? "від 1 до " : "до ") + max + " символів.");
    }
    return value.trim();
}

function parseTags(value) {
    const tags = [...new Set(field(value, "Теги", 280, false)
        .split(",").map(tag => tag.trim().normalize("NFC").toLowerCase()).filter(Boolean))];
    if (tags.length > 8 || tags.some(tag => tag.length > 32)) {
        problem(400, "Вкажіть до восьми тегів довжиною до 32 символів.");
    }
    return tags;
}

async function actor(req, roles = []) {
    const selected = req.get("X-Demo-User");
    if (!selected) problem(400, "Оберіть демонстраційного користувача.");
    const user = await users.findOne({ _id: objectId(selected) });
    if (!user || (roles.length && !roles.includes(user.role))) {
        problem(403, "Обрана роль не має доступу до цієї дії.");
    }
    return user;
}

const countReaction = (value) => ({
    $size: {$filter: {input: "$reactions", as: "reaction", cond: {$eq: ["$$reaction.value", value]}}},
});
const approvedCount = {
    $size: {$filter: {input: "$comments", as: "comment", cond: {$eq: ["$$comment.status", "approved"]}}},
};

const joinNames = [
    {$lookup: {from: "users", localField: "authorId", foreignField: "_id", as: "user"}},
    {$lookup: {from: "categories", localField: "categoryId", foreignField: "_id", as: "category"}},
    {$set: { authorName: {$first: "$user.displayName"}, categoryName: {$first: "$category.name"} }},
];

app.use(express.json({limit: "64kb"}));
app.use(express.static(fileURLToPath(new URL("./public", import.meta.url))));

app.get("/api/options", async (_req, res) => {
    const [categoryList, people] = await Promise.all([
        categories.find({}, {projection: {slug: 1, name: 1, tags: 1}}).sort({name: 1}).toArray(),
        users.find({}, {projection: {displayName: 1, role: 1}}).sort({displayName: 1}).toArray(),
    ]);
    res.json({categories: categoryList, users: people});
});

app.get("/api/posts", async (req, res) => {
    const query = field(req.query.q, "Запит", 120, false);
    const tags = parseTags(req.query.tags);
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    if (typeof req.query.page === "object" || !Number.isInteger(page) || page < 1 || page > 10000) {
        problem(400, "Некоректний номер сторінки.");
    }
    const filter = {};
    if (query) filter.$text = { $search: query };
    if (tags.length) filter.tags = {$all: tags};
    if (req.query.category) filter.categoryId = objectId(req.query.category);
    const pageSize = 8;
    const pipeline = [{$match: filter}];
    if (query) pipeline.push({$set: {score: {$meta: "textScore"}}});
    pipeline.push({
        $facet: {
            totals: [{$count: "n"}],
            items: [
                {$sort: query ? {score: -1, createdAt: -1, _id: -1} : {createdAt: -1, _id: -1}},
                {$skip: (page - 1) * pageSize}, {$limit: pageSize},
                ...joinNames,
                {$project: {
                    title: 1, excerpt: {$substrCP: ["$content", 0, 165]}, authorName: 1, categoryName: 1,
                    tags: 1, views: 1, createdAt: 1, likes: countReaction("like"),
                    dislikes: countReaction("dislike"), comments: approvedCount,
                }},
            ],
        },
    });
    const [{items, totals}] = await posts.aggregate(pipeline).toArray();
    const total = totals[0]?.n ?? 0;
    res.json({items, page, total, pages: Math.max(1, Math.ceil(total / pageSize))});
});

app.get("/api/posts/:id", async (req, res) => {
    const _id = objectId(req.params.id);
    const updated = await posts.updateOne({_id}, {$inc: {views: 1}});
    if (!updated.matchedCount) problem(404, "Публікацію не знайдено.");
    const [result] = await posts.aggregate([
        {$match: {_id}}, ...joinNames,
        {$project: {
            title: 1, content: 1, authorName: 1, categoryName: 1, tags: 1, views: 1, createdAt: 1,
            likes: countReaction("like"), dislikes: countReaction("dislike"),
            comments: {$filter: {input: "$comments", as: "comment", cond: {$eq: ["$$comment.status", "approved"]}}},
        }},
    ]).toArray();
    res.json(result);
});

app.post("/api/posts", async (req, res) => {
    const user = await actor(req, ["author", "admin"]);
    const title = field(req.body?.title, "Заголовок", 150);
    const content = field(req.body?.content, "Текст", 8000);
    const categoryId = objectId(req.body?.categoryId);
    const tags = parseTags(req.body?.tags);
    if (!await categories.findOne({_id: categoryId})) problem(404, "Категорію не знайдено.");
    const date = new Date();
    const {insertedId} = await posts.insertOne({
        title, content, categoryId, tags, authorId: user._id,
        createdAt: date, updatedAt: date, views: 0, reactions: [], comments: [],
    });
    res.status(201).json({_id: insertedId});
});

app.post("/api/posts/:id/reaction", async (req, res) => {
    const user = await actor(req);
    const _id = objectId(req.params.id);
    const value = req.body?.value;
    if (!["like", "dislike"].includes(value)) problem(400, "Оберіть лайк або дизлайк.");
    const post = await posts.findOneAndUpdate({_id}, [
        {$set: {reactions: {$concatArrays: [
            {$filter: {input: "$reactions", as: "reaction", cond: {$ne: ["$$reaction.userId", user._id]}}},
            [{userId: user._id, value}],
        ]}}},
    ], {returnDocument: "after", projection: {reactions: 1}});
    if (!post) problem(404, "Публікацію не знайдено.");
    res.json({
        likes: post.reactions.filter(item => item.value === "like").length,
        dislikes: post.reactions.filter(item => item.value === "dislike").length,
        selected: value,
    });
});

app.post("/api/posts/:id/comments", async (req, res) => {
    const user = await actor(req);
    const _id = objectId(req.params.id);
    const text = field(req.body?.text, "Коментар", 600);
    const comment = {
        _id: new ObjectId(), authorId: user._id, authorName: user.displayName,
        text, createdAt: new Date(), status: "pending",
    };
    const result = await posts.updateOne({_id, "comments.199": {$exists: false}}, {$push: {comments: comment}});
    if (!result.matchedCount) {
        if (!await posts.findOne({_id}, {projection: {_id: 1}})) problem(404, "Публікацію не знайдено.");
        problem(409, "Досягнуто межі коментарів до допису.");
    }
    res.status(201).json({_id: comment._id, status: comment.status});
});

app.get("/api/moderation", async (req, res) => {
    await actor(req, ["admin"]);
    const status = req.query.status ?? "pending";
    if (!["pending", "approved", "rejected"].includes(status)) problem(400, "Некоректний статус.");
    const items = await posts.aggregate([
        {$match: {"comments.status": status}}, {$unwind: "$comments"},
        {$match: {"comments.status": status}}, {$sort: {"comments.createdAt": -1, "comments._id": -1}},
        {$limit: 100}, {$project: {_id: 0, postId: "$_id", postTitle: "$title", comment: "$comments"}},
    ]).toArray();
    res.json(items);
});

app.patch("/api/posts/:id/comments/:commentId", async (req, res) => {
    await actor(req, ["admin"]);
    const status = req.body?.status;
    if (!["approved", "rejected"].includes(status)) problem(400, "Оберіть рішення модерації.");
    const result = await posts.updateOne(
        {_id: objectId(req.params.id), comments: {$elemMatch: {_id: objectId(req.params.commentId), status: "pending"}}},
        {$set: {"comments.$.status": status}},
    );
    if (!result.matchedCount) problem(409, "Коментар відсутній або вже розглянутий.");
    res.json({status});
});

app.get("/api/stats", async (_req, res) => {
    const [topAuthors, popularCategories, [comments]] = await Promise.all([
        posts.aggregate([
            {$group: {_id: "$authorId", posts: {$sum: 1}}}, {$sort: {posts: -1, _id: 1}}, {$limit: 10},
            {$lookup: {from: "users", localField: "_id", foreignField: "_id", as: "user"}},
            {$project: {_id: 0, name: {$first: "$user.displayName"}, posts: 1}},
        ]).toArray(),
        posts.aggregate([
            {$group: {_id: "$categoryId", posts: {$sum: 1}}}, {$sort: {posts: -1, _id: 1}},
            {$lookup: {from: "categories", localField: "_id", foreignField: "_id", as: "category"}},
            {$project: {_id: 0, name: {$first: "$category.name"}, posts: 1}},
        ]).toArray(),
        posts.aggregate([
            {$project: {n: {$size: "$comments"}, approved: approvedCount, views: 1}},
            {$group: {_id: null, posts: {$sum: 1}, total: {$sum: "$n"}, avg: {$avg: "$n"},
                approved: {$sum: "$approved"}, views: {$sum: "$views"}}},
            {$project: {_id: 0}},
        ]).toArray(),
    ]);
    res.json({topAuthors, popularCategories, comments: comments ?? {posts: 0, total: 0, avg: 0, approved: 0, views: 0}});
});

app.use((error, _req, res, _next) => {
    const status = error.status ?? 500;
    if (status >= 500) console.error(error);
    res.status(status).json({error: status >= 500 ? "Сталася помилка сервера." : error.message});
});

const server = app.listen(Number(process.env.PORT ?? 3000), "0.0.0.0", () => {
    console.log("Blog ready. Database: " + db.databaseName);
});
process.on("SIGTERM", () => server.close(() => client.close()));
