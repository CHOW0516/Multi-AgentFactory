FROM ghcr.io/autonomy-logic/openplc-runtime@sha256:b9f9ba95151c40a1eaa761145b71868379df75454453b1b238ce52893844a7ba
COPY test_inputs.py /workdir/core/src/drivers/plugins/python/test_inputs/test_inputs.py
# Upload enables modbus_slave via conf/modbus_slave.json; local test inputs remain separately enabled.
RUN cp plugins_default.conf plugins.conf && printf '\ntest_inputs,./core/src/drivers/plugins/python/test_inputs/test_inputs.py,1,0,,\n' >> plugins.conf
