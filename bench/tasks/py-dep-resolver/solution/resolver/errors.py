class ResolutionError(Exception):
    """No set of versions satisfies the requirements. `package` names the package in conflict."""

    def __init__(self, package, message=None):
        super().__init__(message or f"cannot resolve: no acceptable version of {package}")
        self.package = package
