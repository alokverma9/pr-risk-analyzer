from mypkg.models import User
from . import utils


def greet(name: str) -> str:
    return utils.format_user(User(name))
