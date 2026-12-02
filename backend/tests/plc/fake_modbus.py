"""Recording wire-level Modbus TCP fake. It implements FC3 only, recording EVERY request."""
import asyncio
import struct
from contextlib import asynccontextmanager


class RecordingServer:
    def __init__(self):
        self.codes = []
        self.requests = []
        self.blocks = [[1, 0, 1, 19782, 0, 100 * (channel + 1), 0, channel] for channel in range(8)]
        self.script = []
        self.writers = set()

    async def handle(self, reader, writer):
        self.writers.add(writer)
        try:
            while True:
                transaction, protocol, length, unit = struct.unpack('>HHHB', await reader.readexactly(7))
                body = await reader.readexactly(length - 1)
                code = body[0]
                self.codes.append(code)
                address, count = struct.unpack('>HH', body[1:5])
                self.requests.append((code, address, count, unit))
                if unit != 1:
                    response = bytes([code | 128, 11])
                elif code != 3 or address not in range(0, 64, 8) or count != 8:
                    response = bytes([code | 128, 2])
                else:
                    block = self.script.pop(0) if self.script else self.blocks[address // 8]
                    response = bytes([3, len(block) * 2]) + struct.pack('>' + 'H' * len(block), *block)
                writer.write(struct.pack('>HHHB', transaction, protocol, len(response) + 1, unit) + response)
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()
            await writer.wait_closed()
            self.writers.discard(writer)

    async def disconnect(self):
        for writer in list(self.writers):
            writer.close()
            await writer.wait_closed()


@asynccontextmanager
async def serving():
    fake = RecordingServer()
    server = await asyncio.start_server(fake.handle, '127.0.0.1', 0)
    try:
        yield fake, server.sockets[0].getsockname()[1]
    finally:
        server.close()
        await fake.disconnect()
        await server.wait_closed()
