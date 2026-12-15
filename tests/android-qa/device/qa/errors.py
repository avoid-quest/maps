"""Outcomes a scenario can raise."""


class Failure(AssertionError):
    """An assertion about the app or the device failed. The message is shown in the report."""


class Pending(Exception):
    """The scenario targets behaviour that is being rewritten; it is reported, not run."""


class Skip(Exception):
    """A host prerequisite (such as ffmpeg for films) is missing."""
