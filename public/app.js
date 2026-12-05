const $ = (selector) => document.querySelector(selector);
const date = new Intl.DateTimeFormat("uk-UA", {dateStyle: "medium", timeZone: "Europe/Kyiv"});
const numbers = new Intl.NumberFormat("uk-UA", {maximumFractionDigits: 2});
const roleNames = {author: "автор", reader: "читач", admin: "адміністратор"};
const headings = {
    feed: ["Публікації", "Знайдіть дописи за текстом, категорією або кількома тегами."],
    compose: ["Новий допис", "Виберіть категорію та додайте теги для пошуку."],
    stats: ["Статистика", "Активність авторів, категорій і читачів."],
    moderation: ["Модерація", "Перегляньте коментарі та прийміть рішення."],
};
let people = [];
let view = "feed";
let page = 1;
let pages = 1;
let generation = 0;

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function button(label, action, className = "secondary") {
    const node = element("button", label, className);
    node.type = "button";
    node.addEventListener("click", () => handle(action));
    return node;
}

function notice(message = "", error = false, output = $("#notice")) {
    output.textContent = message;
    output.hidden = !message;
    output.classList.toggle("error", error);
}

async function handle(action, output = $("#notice")) {
    try {
        await action();
    } catch (error) {
        notice(error.message, true, output);
    }
}

function selectedUser() {
    return people.find(person => person._id === $("#actor").value);
}

async function api(path, options = {}) {
    const headers = {};
    if (selectedUser()) headers["X-Demo-User"] = selectedUser()._id;
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch("/api/" + path, {
        method: options.method ?? "GET",
        headers, body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error ?? "Не вдалося виконати запит.");
    }
    return response.json();
}

function updateRole() {
    const role = selectedUser()?.role;
    $("#role-hint").textContent = role ? "Роль — " + roleNames[role] : "";
    $('[data-view="moderation"]').hidden = role !== "admin";
    $('[data-view="compose"]').hidden = !["author", "admin"].includes(role);
    if ((view === "moderation" && role !== "admin") ||
        (view === "compose" && !["author", "admin"].includes(role))) {
        return navigate("feed");
    }
}

async function navigate(target) {
    view = target;
    notice();
    for (const name of Object.keys(headings)) $("#" + name).hidden = name !== target;
    for (const nav of document.querySelectorAll("nav button")) {
        if (nav.dataset.view === target) nav.setAttribute("aria-current", "page");
        else nav.removeAttribute("aria-current");
    }
    [$("#view-title").textContent, $("#view-description").textContent] = headings[target];
    if (target === "feed") await loadFeed();
    if (target === "stats") await loadStats();
    if (target === "moderation") await loadModeration();
}

function addTags(container, tags) {
    for (const tag of tags) container.append(element("span", "#" + tag, "tag"));
}

function renderCard(post) {
    const fragment = $("#post-card").content.cloneNode(true);
    fragment.querySelector(".category").textContent = post.categoryName;
    const open = fragment.querySelector(".title-button");
    open.textContent = post.title;
    open.addEventListener("click", () => handle(() => openPost(post._id)));
    fragment.querySelector(".post-meta").textContent = post.authorName + " · " + date.format(new Date(post.createdAt));
    fragment.querySelector(".excerpt").textContent = post.excerpt;
    addTags(fragment.querySelector(".tags"), post.tags);
    fragment.querySelector(".card-stats").textContent =
        post.views + " переглядів · " + post.likes + " лайків · " + post.comments + " коментарів";
    return fragment;
}

async function loadFeed() {
    const request = ++generation;
    const filters = new URLSearchParams(new FormData($("#filters")));
    filters.set("page", page);
    const result = await api("posts?" + filters);
    if (request !== generation) return;
    pages = result.pages;
    if (page > pages) {
        page = pages;
        return loadFeed();
    }
    $("#posts").replaceChildren(...result.items.map(renderCard));
    $("#result-count").textContent = result.total ? "Знайдено дописів: " + result.total : "За цими умовами дописів немає.";
    $("#page-label").textContent = page + " / " + pages;
    $("#prev").disabled = page <= 1;
    $("#next").disabled = page >= pages;
}

async function openPost(postId) {
    const post = await api("posts/" + postId);
    const dialog = $("#post-dialog");
    $("#detail-category").textContent = post.categoryName;
    const title = element("h2", post.title);
    title.id = "detail-title";
    const tags = element("div", undefined, "tags");
    addTags(tags, post.tags);
    const output = element("p", "", "notice");
    output.hidden = true;
    output.setAttribute("role", "status");
    const reactions = element("div", undefined, "actions");
    const vote = async (value) => {
        await handle(async () => {
            const result = await api("posts/" + postId + "/reaction", {method: "POST", body: {value}});
            like.textContent = "Лайк · " + result.likes;
            dislike.textContent = "Дизлайк · " + result.dislikes;
            like.setAttribute("aria-pressed", String(result.selected === "like"));
            dislike.setAttribute("aria-pressed", String(result.selected === "dislike"));
            notice("Реакцію збережено.", false, output);
        }, output);
    };
    const like = button("Лайк · " + post.likes, () => vote("like"));
    const dislike = button("Дизлайк · " + post.dislikes, () => vote("dislike"));
    reactions.append(like, dislike);
    const comments = element("section", undefined, "comments");
    comments.append(element("h3", "Коментарі"));
    if (!post.comments.length) comments.append(element("p", "Схвалених коментарів поки немає."));
    for (const comment of post.comments) {
        const row = element("div", undefined, "comment");
        row.append(element("strong", comment.authorName), element("p", comment.text));
        comments.append(row);
    }
    const form = element("form", undefined, "comment-form");
    const label = element("label", "Додати коментар");
    const input = element("textarea");
    input.required = true;
    input.maxLength = 600;
    input.rows = 3;
    label.append(input);
    form.append(label, element("button", "Надіслати на перевірку", "primary"));
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        handle(async () => {
            const submit = form.querySelector("button");
            submit.disabled = true;
            try {
                await api("posts/" + postId + "/comments", {method: "POST", body: {text: input.value}});
                form.reset();
                notice("Коментар очікує перевірки.", false, commentNotice);
            } finally {
                submit.disabled = false;
            }
        }, commentNotice);
    });
    const commentNotice = element("p", "", "notice");
    commentNotice.hidden = true;
    commentNotice.setAttribute("role", "status");
    comments.append(form, commentNotice);
    $("#detail").replaceChildren(
        title,
        element("p", post.authorName + " · " + date.format(new Date(post.createdAt)) +
            " · " + post.views + " переглядів", "post-meta"),
        tags, element("p", post.content, "post-content"), reactions, output, comments,
    );
    dialog.showModal();
}

function table(rows, label) {
    const result = element("table");
    const head = result.createTHead().insertRow();
    head.append(element("th", label), element("th", "Дописи"));
    const body = result.createTBody();
    for (const row of rows) {
        const tr = body.insertRow();
        tr.insertCell().textContent = row.name;
        tr.insertCell().textContent = String(row.posts);
    }
    return result;
}

async function loadStats() {
    const result = await api("stats");
    const totals = [
        ["Дописів", result.comments.posts], ["Коментарів", result.comments.total],
        ["Коментарів на допис", result.comments.avg], ["Переглядів", result.comments.views],
    ];
    $("#stat-totals").replaceChildren(...totals.map(([label, value]) => {
        const tile = element("div", undefined, "panel");
        tile.append(element("strong", numbers.format(value)), element("span", label));
        return tile;
    }));
    $("#top-authors").replaceChildren(table(result.topAuthors, "Автор"));
    $("#top-categories").replaceChildren(table(result.popularCategories, "Категорія"));
}

async function loadModeration() {
    const status = $("#status-filter").value;
    const items = await api("moderation?status=" + status);
    $("#moderation-list").replaceChildren(...items.map(({postId, postTitle, comment}) => {
        const item = element("article", undefined, "panel queue-item");
        item.append(element("strong", postTitle), element("p", comment.text),
            element("p", comment.authorName + " · " + date.format(new Date(comment.createdAt)), "post-meta"));
        if (status === "pending") {
            const actions = element("div", undefined, "actions");
            const moderate = async (decision) => {
                for (const control of actions.children) control.disabled = true;
                try {
                    await api("posts/" + postId + "/comments/" + comment._id, {method: "PATCH", body: {status: decision}});
                    await loadModeration();
                    notice(decision === "approved" ? "Коментар схвалено." : "Коментар відхилено.");
                } finally {
                    for (const control of actions.children) control.disabled = false;
                }
            };
            actions.append(button("Схвалити", () => moderate("approved"), "primary"),
                button("Відхилити", () => moderate("rejected")));
            item.append(actions);
        }
        return item;
    }));
    if (!items.length) $("#moderation-list").append(element("p", "Коментарів із цим статусом немає."));
}

for (const control of document.querySelectorAll("[data-view]")) {
    control.addEventListener("click", () => handle(() => navigate(control.dataset.view)));
}
$("#prev").addEventListener("click", () => handle(async () => {if (page > 1) {page--; await loadFeed();}}));
$("#next").addEventListener("click", () => handle(async () => {if (page < pages) {page++; await loadFeed();}}));
$("#filters").addEventListener("submit", (event) => {
    event.preventDefault();
    page = 1;
    notice();
    handle(loadFeed);
});
$("#filters").addEventListener("reset", () => {
    page = 1;
    notice();
    setTimeout(() => handle(loadFeed), 0);
});
$("#actor").addEventListener("change", () => handle(updateRole));
$("#status-filter").addEventListener("change", () => handle(loadModeration));
$("#post-dialog").addEventListener("close", () => handle(loadFeed));

$("#publish-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    handle(async () => {
        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
            const post = await api("posts", {method: "POST", body: Object.fromEntries(new FormData(form))});
            form.reset();
            $("#filters").reset();
            page = 1;
            await navigate("feed");
            notice("Допис опубліковано.");
            await openPost(post._id);
        } finally {
            submit.disabled = false;
        }
    });
});

await handle(async () => {
    const options = await api("options");
    people = options.users;
    for (const person of people) {
        $("#actor").add(new Option(person.displayName + " · " + roleNames[person.role], person._id));
    }
    $("#actor").value = people.find(person => person.role === "reader")._id;
    for (const category of options.categories) {
        $('#filters select[name="category"]').add(new Option(category.name, category._id));
        $('#publish-form select[name="categoryId"]').add(new Option(category.name, category._id));
    }
    await updateRole();
    await loadFeed();
});
