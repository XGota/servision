package ks.servision.backend;

/**
 * What a management operation answers: an HTTP status and a JSON body (null for 204). Operations are plain
 * blocking JDBC and know nothing about HTTP; the routes turn this into a response.
 */
public record Reply(int status, Object body) {
    public static Reply ok(Object body) {
        return new Reply(200, body);
    }

    public static Reply created(Object body) {
        return new Reply(201, body);
    }

    public static Reply noContent() {
        return new Reply(204, null);
    }

    public static Reply error(int status, String error) {
        return new Reply(status, new Views.ErrorBody(error));
    }

    public static Reply notFound(String error) {
        return error(404, error);
    }

    public static Reply conflict(String error) {
        return error(409, error);
    }

    public static Reply invalid(String error) {
        return error(422, error);
    }

    public boolean isOk() {
        return status >= 200 && status < 300;
    }
}
