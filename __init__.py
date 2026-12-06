import asyncio

from comfy_api.latest import ComfyExtension
from server import PromptServer

from .catalog import register_routes
from .hub import LoRADiscoveryHub
from . import profiles, storage

WEB_DIRECTORY = "./js"


class LoRAExtension(ComfyExtension):
    async def on_load(self):
        await asyncio.to_thread(storage.migrate)
        storage.register_job_users(PromptServer.instance)
        storage.register_routes(PromptServer.instance.routes)
        register_routes(PromptServer.instance.routes)
        profiles.register_routes(PromptServer.instance.routes)

    async def get_node_list(self):
        return [LoRADiscoveryHub]


async def comfy_entrypoint():
    return LoRAExtension()
