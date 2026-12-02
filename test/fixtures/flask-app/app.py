from flask import Flask

app = Flask(__name__)


@app.route("/")
def index():
    return "hi"


@app.route("/login", methods=["GET", "POST"])
def login():
    return "ok"


@app.delete("/users/<int:user_id>")
def delete_user(user_id):
    return "", 204
