"""Serves the built frontend in production (PC_STATIC_DIR). In development Vite does this."""
import stat

from starlette.staticfiles import StaticFiles


class Frontend(StaticFiles):
    """The built files, and index.html for any other path, so client-side routes survive a refresh."""

    def lookup_path(self, path):
        try:
            full_path, stat_result = super().lookup_path(path)   # finds nothing outside the folder
            if stat_result and stat.S_ISREG(stat_result.st_mode):
                return full_path, stat_result
        except (OSError, ValueError):   # not a possible file name: too long, or has a null byte
            pass
        return super().lookup_path("index.html")

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        # Revalidate (ETag), or an old cached index.html would ask for scripts that a new build has removed.
        response.headers["Cache-Control"] = "no-cache"
        return response
