"""Authenticated connection to the host's own offline inference service."""

import http.client

from rsi_capture import canonical, load_json, require


class Inference:
    def __init__(self, key, port=8732):
        self.key = key
        self.port = port

    def request(self, operation, **args):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=185)
        try:
            connection.request("POST", "/internal/complete", canonical(dict(operation=operation, **args)),
                               {"Authorization": "Bearer " + self.key, "Content-Type": "application/json"})
            response = connection.getresponse()
            data = load_json(response.read(2 << 20))
            require(response.status == 200, data.get("message", "Start local inference."))
            return data
        finally:
            connection.close()

    def model(self, model, check):
        return Model(self, model, check)


class Model:
    def __init__(self, service, model, check):
        self.service, self.model, self.check = service, model, check
        self.vision = None
        entries = service.request("catalog")["models"]
        selected = next((e for e in entries if e["id"] == model and e["enabled"]), None)
        require(selected, "Choose a registered local model.")
        if selected["vision"]:
            self.vision = self._image

    def _complete(self, prompt, **options):
        self.check()
        answer = self.service.request("complete", prompt=prompt, model=self.model, **options)["answer"]
        self.check()
        return answer

    def __call__(self, prompt):
        return self._complete(prompt)

    def _image(self, prompt, png_base64):
        return self._complete(prompt, image=png_base64)

    def choose(self, prompt, choices):
        answer = self._complete(prompt + "\nAllowed responses: " + ", ".join(choices)
                                + ". Return exactly one response.", choices=choices)
        require(answer in choices, "Model chose an unavailable action.")
        return answer
