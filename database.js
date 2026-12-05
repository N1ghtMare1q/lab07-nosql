import { MongoClient } from "mongodb";
import { seed } from "./seed.js";

const id = { bsonType: "objectId" };
const date = { bsonType: "date" };
const text = (maxLength) => ({ bsonType: "string", minLength: 1, maxLength });
const ids = (maxLength) => ({ bsonType: "array", maxItems: 8, uniqueItems: true, items: text(maxLength) });
const object = (properties) => ({ bsonType: "object", required: Object.keys(properties), properties });

const schemas = {
    users: object({
        username: text(60),
        displayName: text(100),
        email: text(200),
        role: { enum: ["author", "reader", "admin"] },
        createdAt: date,
    }),
    categories: object({ name: text(100), slug: text(60), tags: ids(32) }),
    posts: object({
        title: text(150),
        content: text(8000),
        authorId: id,
        categoryId: id,
        tags: ids(32),
        createdAt: date,
        updatedAt: date,
        views: { bsonType: "int", minimum: 0 },
        comments: {
            bsonType: "array", maxItems: 200,
            items: object({
                _id: id, authorId: id, authorName: text(100), text: text(600),
                createdAt: date, status: { enum: ["pending", "approved", "rejected"] },
            }),
        },
        reactions: {
            bsonType: "array", maxItems: 20,
            items: object({ userId: id, value: { enum: ["like", "dislike"] } }),
        },
    }),
};

export async function openDatabase() {
    const client = new MongoClient(process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017", {
        serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    try {
        const db = client.db("blog_system");
        const existing = new Set((await db.listCollections().toArray()).map(({name}) => name));
        for (const [name, schema] of Object.entries(schemas)) {
            const options = { validator: { $jsonSchema: schema }, validationLevel: "strict", validationAction: "error" };
            if (existing.has(name)) await db.command({ collMod: name, ...options });
            else await db.createCollection(name, options);
        }
        await Promise.all([
            db.collection("users").createIndexes([
                { key: { username: 1 }, unique: true, name: "unique_username" },
                { key: { email: 1 }, unique: true, name: "unique_email" },
            ]),
            db.collection("categories").createIndex({ slug: 1 }, { unique: true, name: "unique_slug" }),
            db.collection("posts").createIndexes([
                { key: { authorId: 1, createdAt: -1 }, name: "author_date" },
                { key: { categoryId: 1, createdAt: -1 }, name: "category_date" },
                { key: { createdAt: -1, _id: -1 }, name: "date_id" },
                { key: { tags: 1 }, name: "tags_multikey" },
                {
                    key: { title: "text", content: "text" }, weights: { title: 4, content: 1 },
                    default_language: "none", name: "title_content_text",
                },
            ]),
        ]);
        await seed(db);
        return { client, db };
    } catch (error) {
        await client.close();
        throw error;
    }
}
